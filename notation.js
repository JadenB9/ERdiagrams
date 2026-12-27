// The text format, one line per entity or relationship:
//
//   ENTITY Name: *key, attr, {many}, derived(), typed:DATE
//   WEAK   Name: ~discriminator, attr
//   REL    name (A, B) 1:N partial/total [attr, attr:DATE]
//   IDENT  name (Strong, Weak) 1:N partial/total
//
// parse() gives a plain description of the diagram with no positions in it:
//   { entities: [{ name, weak, attributes }],
//     rels: [{ name, identifying, ends: [{ name, one, total }], attributes }],
//     problems: ['line 4: ...'] }
// sql.js reads CREATE TABLE scripts into the same thing.
(function (root) {
  'use strict';

  function newAttr(name, pk) {
    return { name, pk: !!pk, discriminator: false, multivalued: false, derived: false, dataType: '' };
  }

  // Splits on commas that aren't inside brackets or quotes, so DECIMAL(10,2) stays whole.
  function splitList(str) {
    const out = [];
    let depth = 0, quoted = false, cur = '';
    for (const ch of str) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && (ch === '(' || ch === '{' || ch === '[')) depth++;
      else if (!quoted && (ch === ')' || ch === '}' || ch === ']')) depth--;
      if (ch === ',' && depth <= 0 && !quoted) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim()).filter(Boolean);
  }

  function unquote(s) {
    s = s.trim();
    return s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s;
  }

  function quoteIfNeeded(name) {
    const n = String(name).replace(/[\r\n]+/g, ' ').trim();
    return !n || /[:,()[\]{}"*~#]/.test(n) ? '"' + n.replace(/"/g, '""') + '"' : n;
  }

  function parseAttr(text) {
    let s = text.trim();
    const attr = newAttr('');
    if (s.startsWith('*')) { attr.pk = true; s = s.slice(1).trim(); }
    else if (s.startsWith('~')) { attr.discriminator = true; s = s.slice(1).trim(); }
    if (s.startsWith('{') && s.endsWith('}')) { attr.multivalued = true; s = s.slice(1, -1).trim(); }
    if (s.endsWith('()')) { attr.derived = true; s = s.slice(0, -2).trim(); }
    const m = s.match(/^("(?:[^"]|"")*"|[^:]*)(?::(.*))?$/);
    attr.name = unquote(m ? m[1] : s);
    attr.dataType = m && m[2] ? m[2].trim() : '';
    return attr;
  }

  function parseAttrs(str) { return splitList(str).map(parseAttr); }

  function parse(text) {
    const entities = [], rels = [], problems = [];
    const known = new Map();
    const lines = String(text).split(/\r?\n/).map((l, i) => ({ text: l.trim(), num: i + 1 }))
      .filter(l => l.text && !l.text.startsWith('#'));

    lines.forEach(l => {
      const m = l.text.match(/^(ENTITY|WEAK)\s+("(?:[^"]|"")*"|[^":]+?)\s*(?::\s*(.*))?$/i);
      if (!m) return;
      l.used = true;
      const name = unquote(m[2]);
      if (!m[2].startsWith('"') && name.includes(',')) {
        problems.push(`line ${l.num}: put a colon between the name and its attributes`);
        return;
      }
      if (known.has(name)) { problems.push(`line ${l.num}: ${name} is defined twice`); return; }
      const ent = { name, weak: m[1].toUpperCase() === 'WEAK', attributes: parseAttrs(m[3] || '') };
      known.set(name, ent);
      entities.push(ent);
    });

    lines.forEach(l => {
      if (l.used) return;
      const m = l.text.match(/^(REL|IDENT)\s+("(?:[^"]|"")*"|[^"(]+?)\s*\(((?:"(?:[^"]|"")*"|[^()"])*)\)\s*([^\s[\]]+)?\s*([^\s[\]]+)?\s*(?:\[(.*)\])?$/i);
      if (!m) { problems.push(`line ${l.num}: "${l.text.slice(0, 40)}" isn't ENTITY, WEAK, REL or IDENT syntax`); return; }
      const name = unquote(m[2]);
      const names = splitList(m[3]).map(unquote);
      if (names.length < 2) { problems.push(`line ${l.num}: ${name} needs two entities in the brackets`); return; }
      const missing = names.filter(n => !known.has(n));
      if (missing.length) { problems.push(`line ${l.num}: ${name} uses undefined ${missing.join(' and ')}`); return; }
      const cards = m[4] ? m[4].split(':') : names.map(() => 'N');
      if (cards.length !== names.length || !cards.every(c => /^[1A-Z]$/i.test(c))) {
        problems.push(`line ${l.num}: cardinality "${m[4]}" should look like 1:N or M:N`); return;
      }
      const parts = m[5] ? m[5].toLowerCase().split('/') : names.map(() => 'partial');
      if (parts.length !== names.length || !parts.every(p => p === 'partial' || p === 'total')) {
        problems.push(`line ${l.num}: participation "${m[5]}" should look like partial/total`); return;
      }
      rels.push({
        name, identifying: m[1].toUpperCase() === 'IDENT',
        ends: names.map((n, i) => ({ name: n, one: cards[i] === '1', total: parts[i] === 'total' })),
        attributes: parseAttrs(m[6] || '')
      });
    });

    return { entities, rels, problems };
  }

  function writeAttr(a) {
    let n = quoteIfNeeded(a.name);
    if (a.dataType) n += ':' + a.dataType;
    if (a.derived) n += '()';
    if (a.multivalued) n = '{' + n + '}';
    if (a.pk) n = '*' + n;
    else if (a.discriminator) n = '~' + n;
    return n;
  }

  function write(diagram) {
    const lines = diagram.entities.map(e =>
      `${e.weak ? 'WEAK' : 'ENTITY'} ${quoteIfNeeded(e.name)}: ${e.attributes.map(writeAttr).join(', ')}`.trim());
    if (diagram.rels.length) lines.push('');
    diagram.rels.forEach(r => {
      if (r.ends.length < 2) { lines.push(`# ${r.name} doesn't join two entities yet`); return; }
      let cards = r.ends.map(e => (e.one ? '1' : 'N'));
      if (cards.length === 2 && cards[0] === 'N' && cards[1] === 'N') cards = ['M', 'N'];
      let line = `${r.identifying ? 'IDENT' : 'REL'} ${quoteIfNeeded(r.name)} (${r.ends.map(e => quoteIfNeeded(e.name)).join(', ')}) ` +
        `${cards.join(':')} ${r.ends.map(e => (e.total ? 'total' : 'partial')).join('/')}`;
      if (r.attributes.length) line += ` [${r.attributes.map(writeAttr).join(', ')}]`;
      lines.push(line);
    });
    return lines.join('\n');
  }

  root.ERNotation = { parse, write, newAttr };
})(typeof window === 'undefined' ? globalThis : window);
