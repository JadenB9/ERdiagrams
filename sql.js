// CREATE TABLE scripts, both ways. write() turns a diagram into tables; read() turns
// tables back into a diagram, in the shape described at the top of notation.js.
(function (root) {
  'use strict';

  // Words that can't be a bare table or column name in Postgres, SQLite or MySQL.
  const RESERVED = new Set(('add all alter analyse analyze and any array as asc asymmetric authorization autoincrement before between binary both ' +
    'by call case cast change character check collate collation column commit concurrently condition constraint create cross current_catalog ' +
    'current_date current_role current_schema current_time current_timestamp current_user database default deferrable delete desc describe ' +
    'distinct do drop each else empty end escape except exists explain false fetch float for foreign freeze from full function generated grant ' +
    'group groups having if ilike in index initially inner insert int interval intersect into is isnull join key keys lag lateral lead leading ' +
    'leave left like limit lines load localtime localtimestamp lock loop match natural not nothing notnull null of offset on only option or ' +
    'order out outer over overlaps partition placing primary procedure range rank read recursive references release rename repeat replace ' +
    'require restrict return returning revoke right row rows schema select session session_user set show signal similar some symmetric system ' +
    'table tablesample then to trailing transaction trigger true union unique unlock update usage use user using values variadic verbose view ' +
    'when where while window with write').split(' '));

  // ---------- writing ----------

  function snake(str) {
    return String(str).replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1_$2').toLowerCase()
      .replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'unnamed';
  }

  function ident(name) { return RESERVED.has(name) || /^\d|[^a-z0-9_]/.test(name) ? `"${name}"` : name; }

  function guessType(name) {
    // whole words, so a candidate isn't a date and a costume isn't a cost
    const words = snake(name).split('_'), last = words[words.length - 1];
    if (/^(id|year|age|count|quantity)$/.test(last)) return 'INT';
    if (words.length > 1 && last === 'at') return 'TIMESTAMP';
    if (words.some(w => w === 'date' || /^(birth|start|end|due|hire|order|ship|release)date$/.test(w))) return 'DATE';
    if (words.some(w => /^(price|salary|cost|amount)s?$/.test(w))) return 'DECIMAL(10,2)';
    return 'VARCHAR(255)';
  }

  function columnType(attr) {
    if (!attr.dataType) return guessType(attr.name);
    if (attr.dataType === 'VARCHAR') return 'VARCHAR(255)';
    if (attr.dataType === 'DECIMAL') return 'DECIMAL(10,2)';
    // MySQL's lists of allowed values; the diagram doesn't keep the values
    if (/^(ENUM|SET)$/i.test(attr.dataType)) return 'VARCHAR(255)';
    return attr.dataType;
  }

  // A column that points at a SERIAL key holds a plain integer.
  function pointerType(type) {
    if (/^bigserial$/i.test(type)) return 'BIGINT';
    return /^(small)?serial$/i.test(type) ? 'INT' : type;
  }

  function write(diagram, title) {
    const tables = [];
    const byName = new Map();
    const usedNames = new Set();
    const unique = (base, used) => {
      let n = base, i = 2;
      while (used.has(n)) n = `${base}_${i++}`;
      used.add(n);
      return n;
    };
    const addTable = (base) => {
      const t = { name: unique(base, usedNames), cols: [], key: [], fks: [], uniques: [] };
      tables.push(t);
      return t;
    };

    diagram.entities.forEach(e => { byName.set(e.name, { e, t: addTable(snake(e.name)), owners: [], ready: false, busy: false }); });

    // who identifies whom: the weak end depends on the other end(s)
    diagram.rels.filter(r => r.identifying && r.ends.length >= 2).forEach(r => {
      const weak = r.ends.filter(en => byName.get(en.name).e.weak);
      if (!weak.length) return;
      const dep = weak.length === r.ends.length ? weak.find(en => !en.one) || weak[weak.length - 1] : weak[0];
      r.ends.filter(en => en !== dep && en.name !== dep.name).forEach(en => byName.get(dep.name).owners.push({ rel: r, name: en.name }));
      r.asKey = true;
    });

    // Copies the key of `target` into table t and returns the column names. A second
    // pointer to the same table, or one from a table to itself, is named after its relationship.
    // A column of t's own key only doubles as the pointer in a one-to-one with the same key.
    const point = (t, target, relName, notNull, prefix, oneToOne) => {
      const taken = k => {
        const c = t.key.find(x => x.name === pointerName(target.t, k.name));
        return c && !(oneToOne && c.type === pointerType(k.type));
      };
      if (target.t === t || target.t.key.some(taken) || target.t.key.some(k => t.fks.some(fk => fk.cols.includes(pointerName(target.t, k.name))))) prefix = prefix || snake(relName);
      const mine = new Set();
      const cols = target.t.key.map(k => {
        // a key of both order_id and id would give order_id twice
        const plain = pointerName(target.t, k.name), again = mine.has(plain);
        const name = prefix || again ? unique(prefix ? prefix + '_' + k.name : plain, new Set(t.cols.map(c => c.name))) : plain;
        mine.add(name);
        const have = t.cols.find(c => c.name === name);
        // an attribute with the same name becomes the pointer, and has to match what it points at
        if (have) { have.type = pointerType(k.type); if (notNull) have.notNull = true; }
        else t.cols.push({ name, type: pointerType(k.type), notNull: !!notNull });
        return name;
      });
      t.fks.push({ name: snake(relName), cols, table: target.t, refs: target.t.key.map(k => k.name) });
      return cols;
    };

    const build = (node) => {
      if (node.ready || node.busy) return;
      node.busy = true;
      const { e, t } = node;
      const plain = e.attributes.filter(a => !a.derived && !a.multivalued);
      const keyCols = [];
      if (e.weak) {
        node.owners.forEach(o => {
          const owner = byName.get(o.name);
          build(owner);
          if (owner.t.key.length) keyCols.push(...point(t, owner, o.rel.name, true));
        });
      }
      const inherited = new Set(t.cols.map(c => c.name)), cols = new Set(inherited);
      plain.forEach(a => {
        const isKey = a.pk || (e.weak && a.discriminator);
        const base = snake(a.name);
        // an attribute that repeats the owner's key is that same column
        if (inherited.has(base)) return;
        const name = unique(base, cols);
        t.cols.push({ name, type: columnType(a), notNull: isKey });
        if (isKey) keyCols.push(name);
      });
      if (!keyCols.length) {
        // nothing marked as a key: use a column called id, or add one, so other tables can point here
        const id = t.cols.find(c => c.name === 'id') || { name: 'id', type: 'INT', made: true };
        if (id.made) t.cols.unshift(id);
        id.notNull = true;
        keyCols.push('id');
      }
      t.key = keyCols.map(n => t.cols.find(c => c.name === n));
      node.ready = true;
      node.busy = false;
    };
    byName.forEach(build);

    byName.forEach(node => {
      node.e.attributes.filter(a => a.multivalued && !a.derived).forEach(a => {
        const t = addTable(node.t.name + '_' + snake(a.name));
        const fk = point(t, node, 'of_' + node.t.name, true);
        const name = unique(snake(a.name), new Set(fk));
        t.cols.push({ name, type: columnType(a), notNull: true });
        t.key = t.cols.slice();
      });
    });

    diagram.rels.forEach(r => {
      if (r.ends.length < 2) return;
      const extra = r.attributes.filter(a => !a.derived);
      const addExtra = t => extra.forEach(a => {
        t.cols.push({ name: unique(snake(a.name), new Set(t.cols.map(c => c.name))), type: columnType(a) });
      });
      if (r.asKey) { addExtra(byName.get((r.ends.find(en => byName.get(en.name).e.weak) || r.ends[0]).name).t); return; }
      const ones = r.ends.filter(en => en.one);
      if (r.ends.length > 2 || !ones.length) {
        const t = addTable(snake(r.name));
        const keys = r.ends.map((en, i) => {
          const again = r.ends.findIndex(o => o.name === en.name) < i;
          const cols = point(t, byName.get(en.name), r.name, true, again ? 'other' : '');
          // SQL Server doesn't let a constraint have the name of its table
          t.fks[t.fks.length - 1].name = t.name + '_' + byName.get(en.name).t.name;
          return { en, cols };
        });
        const many = keys.filter(k => !k.en.one);
        const names = [...new Set((many.length ? many : keys.slice(0, 1)).flatMap(k => k.cols))];
        t.key = names.map(n => t.cols.find(c => c.name === n));
        addExtra(t);
        return;
      }
      // One side holds the pointer: the "many" side, or for 1:1 whichever side always takes part.
      let holder = r.ends.find(en => !en.one);
      if (!holder) holder = r.ends[0].total && !r.ends[1].total ? r.ends[0] : r.ends[1];
      const target = r.ends.find(en => en !== holder);
      const node = byName.get(holder.name);
      const cols = point(node.t, byName.get(target.name), r.name, holder.total, '', holder.one);
      if (holder.one && !(cols.length === node.t.key.length && node.t.key.every(c => cols.includes(c.name)))) node.t.uniques.push(cols);
      addExtra(node.t);
    });

    // Tables that others point at come first; what's left over in a loop is added with ALTER TABLE.
    const done = new Set(), order = [], late = [];
    const visit = (t, path) => {
      if (done.has(t)) return;
      path.add(t);
      t.fks = t.fks.filter(fk => {
        if (fk.table === t || done.has(fk.table)) return true;
        if (path.has(fk.table)) { late.push({ t, fk }); return false; }
        visit(fk.table, path);
        return true;
      });
      path.delete(t);
      done.add(t);
      order.push(t);
    };
    tables.forEach(t => visit(t, new Set()));

    const list = names => names.map(ident).join(', ');
    const constraintNames = new Set(tables.map(t => t.name));
    const fkLine = fk => `CONSTRAINT ${ident(unique(fk.name, constraintNames))} FOREIGN KEY (${list(fk.cols)}) REFERENCES ${ident(fk.table.name)} (${list(fk.refs)})`;
    const out = [`-- ${(title || 'ER diagram').replace(/[\r\n]+/g, ' ')}`, ''];
    order.forEach(t => {
      const items = t.cols.map(c => `${ident(c.name)} ${c.type}${c.notNull ? ' NOT NULL' : ''}`);
      items.push(`PRIMARY KEY (${list(t.key.map(c => c.name))})`);
      t.uniques.forEach(u => items.push(`UNIQUE (${list(u)})`));
      t.fks.forEach(fk => items.push(fkLine(fk)));
      out.push(`CREATE TABLE ${ident(t.name)} (`, items.map(i => '  ' + i).join(',\n'), ');', '');
    });
    late.forEach(({ t, fk }) => out.push(`ALTER TABLE ${ident(t.name)}`, `  ADD ${fkLine(fk)};`, ''));
    diagram.rels.forEach(r => { delete r.asKey; });
    return out.join('\n').trimEnd();
  }

  // customer + customer_id stays customer_id; course + id becomes course_id.
  function pointerName(table, col) {
    return col === table.name || col.startsWith(table.name + '_') || col.includes('_' + table.name + '_') ? col : `${table.name}_${col}`;
  }

  // ---------- reading ----------

  // Words are { v, q } with q set for quoted names; punctuation and strings are { p }.
  function tokenize(sql) {
    const out = [];
    // the rows of a pg_dump file aren't SQL, and one apostrophe in them would swallow the rest
    const text = String(sql).replace(/^COPY\s[^;]*\sFROM\s+stdin[^;]*;[^]*?^\\\.[ \t\r]*$/gim, '');
    // a backslash only escapes the next character in MySQL, and in Postgres strings that start with E
    const mysql = /`|\bENGINE\s*=|\bAUTO_INCREMENT\b/i.test(text);
    const string = (mysql ? '' : "[eE]") + "'(?:[^'\\\\]|''|\\\\[^])*'?" + (mysql ? '' : "|'(?:[^']|'')*'?");
    const re = new RegExp(String.raw`--[^\n]*|#[^\n]*|\/\*[^]*?(?:\*\/|$)|\$(?:\w*)\$[^]*?\$\w*\$|(?:${string})|"((?:[^"]|"")*)"?|` +
      '`((?:[^`]|``)*)`?|' + String.raw`\[([^\]]*)\]?|([\p{L}_@$][\p{L}\p{N}_$@]*)|(\d[\w.]*)|\s+|([^])`, 'gu');
    for (const m of text.matchAll(re)) {
      if (m[1] !== undefined) out.push({ v: m[1].replace(/""/g, '"'), q: true });
      else if (m[2] !== undefined) out.push({ v: m[2].replace(/``/g, '`'), q: true });
      else if (m[3] !== undefined) { if (/\D/.test(m[3])) out.push({ v: m[3], q: true }); }  // [] and [3] are array types
      else if (m[4] !== undefined) out.push({ v: m[4] });
      else if (m[5] !== undefined) out.push({ v: m[5], num: true });
      else if (m[6] !== undefined) out.push({ p: m[6] });
      else if (/^(e?'|\$)/i.test(m[0])) out.push({ p: 'str' });
    }
    return out;
  }

  const isWord = (t, w) => !!t && !t.q && t.v !== undefined && t.v.toUpperCase() === w;
  const isPunc = (t, p) => !!t && t.p === p;

  // The tokens between the bracket at i and its partner, and where it closed.
  function group(toks, i) {
    let depth = 0;
    for (let j = i; j < toks.length; j++) {
      if (isPunc(toks[j], '(')) depth++;
      else if (isPunc(toks[j], ')') && --depth === 0) return { inner: toks.slice(i + 1, j), end: j };
    }
    return { inner: toks.slice(i + 1), end: toks.length };
  }

  function splitCommas(toks) {
    const out = [[]];
    let depth = 0;
    toks.forEach(t => {
      if (isPunc(t, '(')) depth++;
      if (isPunc(t, ')')) depth--;
      if (isPunc(t, ',') && depth === 0) out.push([]);
      else out[out.length - 1].push(t);
    });
    return out.filter(x => x.length);
  }

  const firstWords = toks => splitCommas(toks).map(x => x[0].v).filter(v => v !== undefined);

  // schema.table or db.schema.table: only the last part matters here
  function readName(toks, i) {
    let name = toks[i] && toks[i].v;
    while (isPunc(toks[i + 1], '.') && toks[i + 2]) { i += 2; name = toks[i].v; }
    return { name, next: i + 1 };
  }

  function readReference(toks, i) {
    const { name, next } = readName(toks, i + 1);
    const cols = isPunc(toks[next], '(') ? firstWords(group(toks, next).inner) : [];
    return { table: name, refs: cols };
  }

  const COLUMN_WORDS = new Set(['PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'REFERENCES', 'DEFAULT', 'CHECK', 'CONSTRAINT', 'GENERATED', 'AS', 'AUTO_INCREMENT',
    'AUTOINCREMENT', 'IDENTITY', 'COLLATE', 'COMMENT', 'KEY', 'ON', 'ENCODE', 'STORED', 'VIRTUAL', 'CHARACTER', 'CHARSET', 'UNSIGNED', 'ZEROFILL', 'INVISIBLE', 'ENABLE', 'DISABLE']);

  function readColumn(toks, table) {
    const col = { name: toks[0].v, type: '', notNull: false, derived: false };
    let i = 1;
    const type = [];
    while (i < toks.length && toks[i].v !== undefined && (!COLUMN_WORDS.has(toks[i].v.toUpperCase()) || (!type.length && isWord(toks[i], 'CHARACTER')))) {
      if (isPunc(toks[i + 1], '.')) { i += 2; continue; }  // public.status is the type status
      type.push(toks[i].v.toUpperCase());
      i++;
      if (isPunc(toks[i], '(')) {
        const g = group(toks, i);
        g.inner = g.inner.filter((t, j) => !(j && (isWord(t, 'BYTE') || isWord(t, 'CHAR'))));  // Oracle's VARCHAR2(20 BYTE)
        // ENUM('a','b') and friends: the list is too long for a diagram
        if (g.inner.length && g.inner.every(t => t.num || isPunc(t, ',') || isWord(t, 'MAX'))) type[type.length - 1] += '(' + g.inner.map(t => t.p || t.v).join('') + ')';
        i = g.end + 1;
      }
    }
    col.type = type.join(' ');
    for (; i < toks.length; i++) {
      const t = toks[i];
      if (isWord(t, 'PRIMARY')) table.pk = [col.name];
      else if (isWord(t, 'NOT') && isWord(toks[i + 1], 'NULL')) { col.notNull = true; i++; }
      else if (isWord(t, 'UNIQUE')) table.uniques.push([col.name]);
      else if (isWord(t, 'REFERENCES')) table.fks.push({ cols: [col.name], ...readReference(toks, i) });
      else if (isWord(t, 'AS') && isPunc(toks[i + 1], '(')) col.derived = true;
      if (isPunc(t, '(')) i = group(toks, i).end;
    }
    return col;
  }

  function readConstraint(toks, table) {
    let i = 0, name = '';
    if (isWord(toks[0], 'CONSTRAINT')) {
      i = 1;
      if (!['PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK'].some(w => isWord(toks[1], w))) { name = toks[1] ? toks[1].v || '' : ''; i = 2; }
    }
    const open = toks.findIndex((t, j) => j >= i && isPunc(t, '('));
    if (isWord(toks[i], 'PRIMARY') && open > 0) { table.pk = firstWords(group(toks, open).inner); return true; }
    if (isWord(toks[i], 'FOREIGN') && open > 0) {
      const g = group(toks, open);
      const at = toks.findIndex((t, j) => j > g.end && isWord(t, 'REFERENCES'));
      if (at > 0) table.fks.push({ name, cols: firstWords(g.inner), ...readReference(toks, at) });
      return true;
    }
    if (isWord(toks[i], 'UNIQUE')) {
      if (open > 0) table.uniques.push(firstWords(group(toks, open).inner));
      return true;
    }
    if (i > 0) return true;
    if (['CHECK', 'EXCLUDE'].some(w => isWord(toks[0], w)) && open > 0) return true;
    if (['KEY', 'INDEX', 'FULLTEXT', 'SPATIAL'].some(w => isWord(toks[0], w)) && open > 0 && open <= 3) {
      // KEY name (cols), unlike a column called "key" with a type such as VARCHAR(20)
      return !group(toks, open).inner.every(t => t.num);
    }
    // PERIOD FOR SYSTEM_TIME, unlike a column called "period"
    return isWord(toks[0], 'LIKE') || (isWord(toks[0], 'PERIOD') && isWord(toks[1], 'FOR'));
  }

  function readTables(sql) {
    const tables = new Map(), problems = [];
    const find = n => tables.get(String(n).toLowerCase());
    const toks = tokenize(sql);
    // Semicolons end a statement, but SQL Server scripts separate them with GO
    const statements = [[]];
    let depth = 0;
    toks.forEach((t, i) => {
      if (isPunc(t, '(')) depth++;
      if (isPunc(t, ')')) depth = Math.max(0, depth - 1);
      const fresh = depth === 0 && (isWord(t, 'CREATE') || (isWord(t, 'ALTER') && isWord(toks[i + 1], 'TABLE')));
      if (isPunc(t, ';') || fresh) { statements.push([]); depth = 0; }
      if (!isPunc(t, ';')) statements[statements.length - 1].push(t);
    });

    statements.forEach(st => {
      if (isWord(st[0], 'CREATE')) {
        const at = st.findIndex(t => isWord(t, 'TABLE'));
        if (at < 0 || at > 4) {
          const on = st.findIndex(t => isWord(t, 'ON'));
          if (isWord(st[1], 'UNIQUE') && isWord(st[2], 'INDEX') && on > 0) {
            const r = readName(st, on + 1), t = find(r.name);
            const open = st.findIndex((x, j) => j >= r.next && isPunc(x, '('));
            if (t && open > 0) t.uniques.push(firstWords(group(st, open).inner));
          }
          return;
        }
        let i = at + 1;
        if (isWord(st[i], 'IF')) i += 3;
        const { name, next } = readName(st, i);
        if (name === undefined) return;
        if (!isPunc(st[next], '(')) { problems.push(`${name} has no column list`); return; }
        if (find(name)) { problems.push(`${name} is created twice; the first one was used`); return; }
        const table = { name, cols: [], pk: [], fks: [], uniques: [] };
        splitCommas(group(st, next).inner).forEach(item => {
          if (item[0].v === undefined || readConstraint(item, table)) return;
          table.cols.push(readColumn(item, table));
        });
        tables.set(name.toLowerCase(), table);
      } else if (isWord(st[0], 'ALTER') && isWord(st[1], 'TABLE')) {
        let i = 2;
        if (isWord(st[i], 'IF')) i += 2;
        if (isWord(st[i], 'ONLY')) i++;
        const { name, next } = readName(st, i);
        const table = find(name);
        if (!table) { if (name !== undefined) problems.push(`ALTER TABLE ${name}: that table isn't in the script`); return; }
        const take = part => {
          if (isPunc(part[0], '(')) splitCommas(group(part, 0).inner).forEach(take);  // Oracle: ADD (a INT, b INT)
          else if (part.length > 1 && !readConstraint(part, table) && part[0].v !== undefined) table.cols.push(readColumn(part, table));
        };
        let adding = false;
        splitCommas(st.slice(next)).forEach(part => {
          const add = part.findIndex(t => isWord(t, 'ADD'));
          if (add >= 0 && add <= 2) {
            adding = true;
            part = part.slice(add + (isWord(part[add + 1], 'COLUMN') ? 2 : 1));
            if (isWord(part[0], 'IF')) part = part.slice(3);
          // SQL Server: one ADD for several, with commas between them
          } else if (!adding || ['ALTER', 'DROP', 'MODIFY', 'CHANGE', 'RENAME', 'ENABLE', 'DISABLE', 'OWNER', 'SET'].some(w => isWord(part[0], w))) {
            adding = false;
            return;
          }
          take(part);
        });
      }
    });
    return { tables: [...tables.values()], find, problems };
  }

  const lower = arr => arr.map(s => String(s).toLowerCase());
  const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));

  // fk_orders_customer, orders_customer_id_fkey, orders_ibfk_1: names a tool made up
  function relName(fk, target) {
    const n = fk.name || '';
    if (n && n.length <= 30 && !/^fk|fk$|_fkey|ibfk|foreign|^constraint|^sys_|\$|\d{3,}/i.test(n)) return n;
    const role = fk.cols.length === 1 ? fk.cols[0].replace(/_?(id|no|code|key|num|fk)$/i, '') : '';
    const t = target.name.toLowerCase(), r = role.toLowerCase();
    // a column with the name of the key it points at says nothing about the relationship
    if (fk.cols.length === 1 && lower(target.pk).includes(fk.cols[0].toLowerCase())) return 'has';
    return r && !t.includes(r) && !r.startsWith(t.replace(/s$/, '')) ? role : 'has';
  }

  function read(sql) {
    const { tables, find, problems } = readTables(sql);
    const entities = [], rels = [], notes = [];
    const pointedAt = new Set();

    tables.forEach(t => {
      const has = new Set(lower(t.cols.map(c => c.name)));
      t.fks = t.fks.filter(fk => {
        fk.target = find(fk.table);
        if (!fk.target) { problems.push(`${t.name}.${fk.cols.join(', ')} points at ${fk.table}, which isn't in the script`); return false; }
        fk.cols = fk.cols.filter(c => has.has(c.toLowerCase()));
        return fk.cols.length > 0;
      });
      // the same pointer written on the column and again as a constraint
      t.fks = t.fks.filter((fk, i) => !t.fks.some((o, j) => j < i && o.target === fk.target && same(lower(o.cols), lower(fk.cols))));
      t.fks.forEach(fk => { if (fk.target !== t) pointedAt.add(fk.target); });
    });

    const attrOf = (c, extra) => ({ name: c.name, pk: false, discriminator: false, multivalued: false, derived: c.derived, dataType: c.type.slice(0, 30), ...extra });
    const listed = [];

    tables.forEach(t => {
      const pk = lower(t.pk);
      const isKeyFk = fk => pk.length && lower(fk.cols).every(c => pk.includes(c));
      const keyFks = t.fks.filter(isKeyFk);
      const covered = new Set(keyFks.flatMap(fk => lower(fk.cols)));
      const rest = pk.filter(c => !covered.has(c));
      const fkCols = new Set(t.fks.flatMap(fk => lower(fk.cols)));
      const plain = t.cols.filter(c => !fkCols.has(c.name.toLowerCase()));

      const joins = pk.length ? keyFks.length >= 2 && !rest.length && keyFks.length === t.fks.length
        : t.fks.length === 2 && !plain.length;
      if (joins && !pointedAt.has(t) && !t.fks.some(fk => fk.target === t)) {
        rels.push({ name: t.name, identifying: false,
          ends: t.fks.map(fk => ({ name: fk.target.name, one: false, total: false })), attributes: plain.map(c => attrOf(c)) });
        return;
      }
      if (keyFks.length === 1 && t.fks.length === 1 && rest.length === 1 && t.cols.length === pk.length && !pointedAt.has(t) && keyFks[0].target !== t) {
        const c = t.cols.find(x => x.name.toLowerCase() === rest[0]);
        listed.push({ owner: keyFks[0].target, attr: attrOf(c, { multivalued: true }) });
        notes.push(`${t.name} became {${c.name}} on ${keyFks[0].target.name}`);
        return;
      }

      const weak = keyFks.length > 0 && rest.length > 0 && keyFks.some(fk => fk.target !== t);
      const attributes = t.cols
        .filter(c => !fkCols.has(c.name.toLowerCase()) || (!weak && pk.includes(c.name.toLowerCase())))
        .map(c => {
          const inKey = pk.includes(c.name.toLowerCase());
          return attrOf(c, { pk: inKey && !weak, discriminator: inKey && weak });
        });
      entities.push({ name: t.name, weak, attributes, table: t });
      t.fks.forEach(fk => {
        const cols = lower(fk.cols);
        const identifying = weak && isKeyFk(fk) && fk.target !== t;
        const required = cols.every(c => pk.includes(c) || t.cols.some(x => x.name.toLowerCase() === c && x.notNull));
        rels.push({ name: relName(fk, fk.target), identifying, attributes: [], ends: [
          { name: fk.target.name, one: true, total: false },
          { name: t.name, one: same(cols, pk) || t.uniques.some(u => same(lower(u), cols)), total: required }
        ] });
      });
    });

    // a list can only hang off something that is drawn as an entity
    listed.forEach(({ owner, attr }) => {
      const ent = entities.find(e => e.table === owner);
      if (ent) ent.attributes.push(attr);
      else problems.push(`${attr.name} has no entity to belong to`);
    });
    entities.forEach(e => { delete e.table; });
    return { entities, rels, problems, notes, tableCount: tables.length };
  }

  root.ERSql = { write, read, snake };
})(typeof window === 'undefined' ? globalThis : window);
