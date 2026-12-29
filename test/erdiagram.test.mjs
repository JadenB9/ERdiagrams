import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../notation.js';
import '../sql.js';
import '../layout.js';

const { parse, write } = globalThis.ERNotation;
const sql = globalThis.ERSql;
const { arrange } = globalThis.ERLayout;

const STORE = `ENTITY Customer: *customer_id, name, email, {address}
ENTITY Product: *product_id, name, price:DECIMAL(10,2), stock:INT
ENTITY Supplier: *supplier_id, name
ENTITY Purchase: *purchase_id, purchase_date:DATE, total()
WEAK LineItem: ~line_no:INT, quantity:INT

REL places (Customer, Purchase) 1:N partial/total
IDENT contains (Purchase, LineItem) 1:N total/total
REL for_product (Product, LineItem) 1:N partial/total
REL supplies (Supplier, Product) M:N partial/total [lead_days:INT]`;

const byName = (list, n) => list.find(x => x.name === n);
const colNames = e => e.attributes.map(a => (a.pk ? '*' : a.discriminator ? '~' : '') + a.name);

test('notation: reads types with commas, types on relationship attributes, and flags', () => {
  const d = parse(STORE);
  assert.deepEqual(d.problems, []);
  assert.equal(byName(d.entities, 'Product').attributes[2].dataType, 'DECIMAL(10,2)');
  assert.equal(byName(d.entities, 'Customer').attributes[3].multivalued, true);
  assert.equal(byName(d.entities, 'Purchase').attributes[2].derived, true);
  assert.deepEqual(byName(d.rels, 'supplies').attributes.map(a => [a.name, a.dataType]), [['lead_days', 'INT']]);
  assert.deepEqual(byName(d.rels, 'places').ends, [{ name: 'Customer', one: true, total: false }, { name: 'Purchase', one: false, total: true }]);
});

test('notation: writing and reading again gives the same diagram', () => {
  const d = parse(STORE);
  assert.deepEqual(parse(write(d)), d);
});

test('notation: names with spaces, punctuation and accents survive', () => {
  const d = { entities: [
    { name: 'Line Item', weak: false, attributes: [{ name: 'price, net', pk: true, discriminator: false, multivalued: false, derived: false, dataType: '' }] },
    { name: 'Café (old)', weak: false, attributes: [] },
    { name: 'constructor', weak: false, attributes: [] }
  ], rels: [{ name: 'sold at', identifying: false, ends: [{ name: 'Line Item', one: false, total: false }, { name: 'Café (old)', one: true, total: true }], attributes: [] }], problems: [] };
  assert.deepEqual(parse(write(d)), d);
});

test('notation: three-way relationships', () => {
  const d = parse('ENTITY A: *a\nENTITY B: *b\nENTITY C: *c\nREL r (A, B, C) M:N:1 partial/total/partial');
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.rels[0].ends.map(e => [e.name, e.one, e.total]), [['A', false, false], ['B', false, true], ['C', true, false]]);
  assert.match(write(d), /REL r \(A, B, C\) N:N:1 partial\/total\/partial/);
});

test('notation: problems name the line and nothing is dropped silently', () => {
  const d = parse('ENTITY A: *id\n\nENTITY A: *id\nWHAT is this\nREL r (A, Nope) 1:N partial/partial\nREL s (A, A) 1-N partial/partial\nREL t (A, A) 1:N maybe/total');
  assert.equal(d.entities.length, 1);
  assert.equal(d.rels.length, 0);
  assert.deepEqual(d.problems.map(p => p.match(/^line (\d+)/)[1]), ['3', '4', '5', '6', '7']);
});

test('SQL out: keys, foreign keys and types follow the diagram', () => {
  const s = sql.write(parse(STORE), 'Shop');
  assert.match(s, /^-- Shop\n/);
  assert.match(s, /CONSTRAINT places FOREIGN KEY \(customer_id\) REFERENCES customer \(customer_id\)/);
  assert.match(s, /customer_id INT NOT NULL,\n {2}PRIMARY KEY \(purchase_id\)/);
  assert.match(s, /CREATE TABLE line_item \([\s\S]*PRIMARY KEY \(purchase_id, line_no\)/);
  assert.match(s, /CREATE TABLE supplies \([\s\S]*lead_days INT,\n {2}PRIMARY KEY \(supplier_id, product_id\)/);
  assert.doesNotMatch(s, /total/);
  // a table is always created before the ones that point at it
  assert.ok(s.indexOf('CREATE TABLE customer (') < s.indexOf('CREATE TABLE purchase ('));
});

test('SQL out: awkward diagrams still give usable SQL', () => {
  const s = sql.write(parse(`ENTITY Order: *id:SERIAL, group
ENTITY Person: name
WEAK Page: ~no
REL manages (Person, Person) 1:N partial/partial
REL knows (Person, Person) M:N partial/partial
REL a (Order, Person) 1:N partial/partial
REL b (Person, Order) 1:N partial/partial
REL c (Order, Person) 1:1 total/partial`));
  assert.match(s, /CREATE TABLE "order" \(/);
  assert.match(s, /"group" VARCHAR\(255\)/);
  assert.match(s, /CREATE TABLE person \(\n {2}id INT NOT NULL/);
  assert.match(s, /manages_id INT/);
  assert.match(s, /person_id INT NOT NULL,\n {2}other_id INT NOT NULL,\n {2}PRIMARY KEY \(person_id, other_id\)/);
  assert.match(s, /ALTER TABLE/);
  // no table repeats a column
  for (const m of s.matchAll(/CREATE TABLE [^(]+\(\n([\s\S]*?)\n\);/g)) {
    const cols = m[1].split('\n').map(l => l.trim()).filter(l => !/^(PRIMARY|UNIQUE|CONSTRAINT)/.test(l)).map(l => l.split(' ')[0]);
    assert.equal(new Set(cols).size, cols.length, m[0]);
  }
});

test('SQL in: a diagram written as SQL reads back with the same shape', () => {
  const d = sql.read(sql.write(parse(STORE)));
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.entities.map(e => [e.name, e.weak]).sort(), [['customer', false], ['line_item', true], ['product', false], ['purchase', false], ['supplier', false]]);
  assert.deepEqual(colNames(byName(d.entities, 'line_item')), ['~line_no', 'quantity']);
  assert.equal(byName(d.entities, 'customer').attributes.find(a => a.name === 'address').multivalued, true);
  assert.deepEqual(d.rels.map(r => [r.name, r.identifying, r.ends.map(e => `${e.name}:${e.one ? 1 : 'N'}${e.total ? '!' : ''}`).join(' ')]).sort(), [
    ['contains', true, 'purchase:1 line_item:N!'],
    ['for_product', false, 'product:1 line_item:N!'],
    ['places', false, 'customer:1 purchase:N!'],
    ['supplies', false, 'supplier:N product:N']
  ]);
  assert.deepEqual(byName(d.rels, 'supplies').attributes.map(a => a.name), ['lead_days']);
});

test('SQL in: MySQL dump', () => {
  const d = sql.read(`DROP TABLE IF EXISTS \`users\`;
/*!40101 SET character_set_client = utf8 */;
CREATE TABLE \`users\` (
  \`id\` int(10) unsigned NOT NULL AUTO_INCREMENT,
  \`email\` varchar(255) COLLATE utf8_unicode_ci NOT NULL DEFAULT 'a, b); -- x',
  \`role\` enum('admin','user') NOT NULL,
  \`manager_id\` int(10) unsigned DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`users_email_unique\` (\`email\`),
  KEY \`idx_manager\` (\`manager_id\`),
  CONSTRAINT \`users_ibfk_1\` FOREIGN KEY (\`manager_id\`) REFERENCES \`users\` (\`id\`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
INSERT INTO \`users\` VALUES (1,'CREATE TABLE x (id INT);','admin',NULL);
CREATE TABLE posts (id INT PRIMARY KEY, user_id INT NOT NULL, body TEXT, FOREIGN KEY (user_id) REFERENCES users(id));
CREATE TABLE post_tags (post_id INT, tag VARCHAR(30), PRIMARY KEY (post_id, tag), FOREIGN KEY (post_id) REFERENCES posts(id));`);
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.entities.map(e => e.name), ['users', 'posts']);
  assert.deepEqual(colNames(d.entities[0]), ['*id', 'email', 'role']);
  assert.equal(d.entities[0].attributes[2].dataType, 'ENUM');
  assert.equal(d.entities[1].attributes.at(-1).multivalued, true);
  assert.deepEqual(d.rels.map(r => [r.name, r.ends.map(e => e.name + (e.total ? '!' : ''))]), [['manager', ['users', 'users']], ['has', ['users', 'posts!']]]);
});

test('SQL in: Postgres dump with ALTER TABLE keys', () => {
  const d = sql.read(`CREATE TABLE public.course (
    course_id integer NOT NULL, title character varying(80) NOT NULL, tags text[],
    price numeric(10,2) GENERATED ALWAYS AS (credits * 100) STORED, made timestamp with time zone DEFAULT now());
CREATE TABLE public."Section" (course_id integer NOT NULL, term text NOT NULL, room text);
CREATE TABLE public.enrolment (student_id int, course_id int, term text, grade char(1));
CREATE TABLE public.student (student_id int GENERATED ALWAYS AS IDENTITY, name text);
ALTER TABLE ONLY public.course ADD CONSTRAINT course_pkey PRIMARY KEY (course_id);
ALTER TABLE ONLY public.student ADD CONSTRAINT student_pkey PRIMARY KEY (student_id);
ALTER TABLE ONLY public."Section" ADD CONSTRAINT section_pkey PRIMARY KEY (course_id, term);
ALTER TABLE ONLY public.enrolment ADD CONSTRAINT enrolment_pkey PRIMARY KEY (student_id, course_id, term);
ALTER TABLE ONLY public."Section" ADD CONSTRAINT section_course_id_fkey FOREIGN KEY (course_id) REFERENCES public.course(course_id);
ALTER TABLE ONLY public.enrolment ADD CONSTRAINT enrolment_s_fkey FOREIGN KEY (student_id) REFERENCES public.student(student_id);
ALTER TABLE ONLY public.enrolment ADD CONSTRAINT enrolment_c_fkey FOREIGN KEY (course_id, term) REFERENCES public."Section"(course_id, term);`);
  assert.deepEqual(d.problems, []);
  const course = byName(d.entities, 'course');
  assert.deepEqual(course.attributes.map(a => a.dataType), ['INTEGER', 'CHARACTER VARYING(80)', 'TEXT', 'NUMERIC(10,2)', 'TIMESTAMP WITH TIME ZONE']);
  assert.equal(course.attributes[3].derived, true);
  assert.equal(byName(d.entities, 'student').attributes[0].derived, false);
  assert.deepEqual(colNames(byName(d.entities, 'Section')), ['~term', 'room']);
  assert.deepEqual(byName(d.rels, 'enrolment').ends.map(e => e.name), ['student', 'Section']);
  assert.deepEqual(byName(d.rels, 'enrolment').attributes.map(a => a.name), ['grade']);
});

test('SQL in: SQL Server brackets and GO, missing tables, junk', () => {
  const d = sql.read(`CREATE TABLE [dbo].[A] ([Id] INT IDENTITY(1,1) NOT NULL, [key] NVARCHAR(MAX), CONSTRAINT [PK_A] PRIMARY KEY CLUSTERED ([Id] ASC))
GO
CREATE TABLE [dbo].[B] ([Id] INT NOT NULL PRIMARY KEY REFERENCES [dbo].[A]([Id]), [C] INT REFERENCES Gone(Id))
GO
ALTER TABLE [dbo].[A] WITH CHECK ADD CONSTRAINT [likes] FOREIGN KEY([key]) REFERENCES [dbo].[B] ([Id])`);
  assert.deepEqual(d.entities.map(e => [e.name, colNames(e).join(' ')]), [['A', '*Id'], ['B', '*Id C']]);
  assert.equal(d.problems.length, 1);
  assert.match(d.problems[0], /Gone, which isn't in the script/);
  assert.deepEqual(d.rels.map(r => [r.name, r.ends.map(e => (e.one ? '1' : 'N')).join(':')]), [['likes', '1:N'], ['has', '1:1']]);
  for (const junk of ['', 'hello', 'CREATE TABLE', 'CREATE TABLE x', 'CREATE TABLE x (', '(((', "'", 'CREATE TABLE x (,,,);', 'ALTER TABLE y ADD']) assert.doesNotThrow(() => sql.read(junk), junk);
});

test('layout: nothing overlaps, and the same diagram always lands the same way', () => {
  for (const size of [1, 2, 7, 40, 160]) {
    const nodes = [], edges = [];
    for (let i = 0; i < size; i++) nodes.push({ id: i + 1, w: 140 + (i % 3) * 40, h: 60 + (i % 5) * 40 });
    for (let i = 1; i < size; i++) edges.push([i + 1, ((i * 7) % i) + 1]);
    const at = arrange(nodes, edges);
    assert.deepEqual([...arrange(nodes, edges)], [...at]);
    for (const a of nodes) for (const b of nodes) {
      if (a.id >= b.id) continue;
      const p = at.get(a.id), q = at.get(b.id);
      assert.ok(Math.abs(p.x - q.x) >= (a.w + b.w) / 2 || Math.abs(p.y - q.y) >= (a.h + b.h) / 2, `${size}: ${a.id} over ${b.id}`);
    }
  }
});

// ---- found by using every feature of the page in December 2026; one test for each bug ----

const table = (s, name) => (s.match(new RegExp(`CREATE TABLE "?${name}"? \\(([\\s\\S]*?)\\n\\);`)) || [])[1] || '';

test('notation: the part an entity plays in a relationship is kept', () => {
  const text = 'ENTITY Person: *id\nENTITY "Same as before": *id\n\nREL manages (Person as boss, Person as "worker, any") 1:N partial/partial\nREL r ("Same as before", Person) M:N partial/partial';
  const d = parse(text);
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.rels[0].ends.map(e => [e.name, e.role]), [['Person', 'boss'], ['Person', 'worker, any']]);
  assert.equal(d.rels[1].ends[0].name, 'Same as before');
  assert.deepEqual(parse(write(d)), d);
  // without quotes too, as long as there is an entity by that name
  assert.equal(parse('ENTITY Same as before: *id\nENTITY B: *id\nREL r (Same as before, B) 1:N').rels[0].ends[0].name, 'Same as before');
});

test('notation: a line between two entities leaves a note, not silence', () => {
  assert.match(write({ entities: [], rels: [], loose: [['A', 'B']] }), /^# A and B are joined with no relationship/m);
});

test('SQL out: types are guessed from whole words, camel case and spaces included', () => {
  const s = table(sql.write(parse('ENTITY Student: *studentID, candidate, update_count, birthdate, End Date, costume, unit price, created_at')), 'student');
  for (const line of ['student_id INT NOT NULL', 'candidate VARCHAR', 'update_count INT', 'birthdate DATE', 'end_date DATE', 'costume VARCHAR', 'unit_price DECIMAL', 'created_at TIMESTAMP']) assert.ok(s.includes('\n  ' + line), line + '\n' + s);
});

test('SQL out: a pointer has the type of what it points at', () => {
  const s = sql.write(parse('ENTITY Customer: *customer_id\nENTITY Purchase: *id, customer_id:VARCHAR(10)\nREL places (Customer, Purchase) 1:N partial/total'));
  assert.match(table(s, 'purchase'), /customer_id INT NOT NULL/);
});

test('SQL out: a pointer never takes over a key that means something else, or one column twice', () => {
  const a = sql.write(parse('ENTITY Student:\nENTITY Bed: *student_id:VARCHAR(20)\nREL sleeps (Student, Bed) 1:N'));
  assert.match(table(a, 'bed'), /student_id VARCHAR\(20\) NOT NULL,\n {2}sleeps_id INT/);
  const b = table(sql.write(parse('ENTITY Order: *order_id, *id\nENTITY Box: *no\nREL holds (Order, Box) 1:N')), 'box');
  assert.match(b, /FOREIGN KEY \(order_id, order_id_2\) REFERENCES "order" \(order_id, id\)/);
  // one-to-one with the same key: the key is the pointer
  const c = table(sql.write(parse('ENTITY Person: *person_id\nENTITY Student: *person_id\nREL is (Person, Student) 1:1 partial/total')), 'student');
  assert.equal(c.trim(), 'person_id INT NOT NULL,\n  PRIMARY KEY (person_id),\n  CONSTRAINT "is" FOREIGN KEY (person_id) REFERENCES person (person_id)');
});

test('SQL out: values lists from MySQL become text, and constraints are not named like a table', () => {
  const s = sql.write(sql.read("CREATE TABLE `t` (`id` int PRIMARY KEY, `a` enum('x','y'), `b` set('x'))"));
  assert.doesNotMatch(s, /ENUM|SET/);
  const m = sql.write(parse('ENTITY A: *id\nENTITY B: *id\nREL likes (A, B) M:N'));
  assert.match(m, /CONSTRAINT likes_a FOREIGN KEY[\s\S]*CONSTRAINT likes_b FOREIGN KEY/);
});

test('SQL in: odd column names and types do not lose a column, and a table that points at itself does not crash', () => {
  const cols = s => sql.read(s).entities.map(e => e.name + ': ' + e.attributes.map(a => a.name + ' ' + a.dataType).join(', '));
  assert.deepEqual(cols('CREATE TABLE lesson (id INT PRIMARY KEY, period VARCHAR(20), PERIOD FOR SYSTEM_TIME (a, b))'), ['lesson: id INT, period VARCHAR(20)']);
  assert.deepEqual(cols('CREATE TABLE u (id INT PRIMARY KEY, a INT, UNIQUE NULLS NOT DISTINCT (a))'), ['u: id INT, a INT']);
  assert.deepEqual(cols('CREATE TABLE d (n VARCHAR2(14 BYTE), s public.status, t "hr"."kind")'), ['d: n VARCHAR2(14), s STATUS, t KIND']);
  const self = sql.read('CREATE TABLE a (x INT, y INT, FOREIGN KEY (x) REFERENCES a(x), FOREIGN KEY (y) REFERENCES b(y)); CREATE TABLE b (y INT PRIMARY KEY)');
  assert.deepEqual(self.entities.map(e => e.name), ['a', 'b']);
  assert.doesNotThrow(() => sql.write(self));
});

test('SQL in: rows, functions and backslashes in a dump do not swallow what follows', () => {
  const d = sql.read(`CREATE TABLE public.club (id integer NOT NULL, folder text DEFAULT 'C:\\', kind text);
COPY public.club (id, folder, kind) FROM stdin;
1	O'Brien	x
\\.

CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN -- don't
 END; $$;
CREATE TABLE public.member (id integer NOT NULL, club_id integer NOT NULL, note text DEFAULT E'it\\'s');
ALTER TABLE ONLY public.club ADD CONSTRAINT club_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.member ADD CONSTRAINT member_fkey FOREIGN KEY (club_id) REFERENCES public.club(id);`);
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.entities.map(colNames), [['*id', 'folder', 'kind'], ['id', 'note']]);
  assert.deepEqual(d.rels.map(r => r.ends.map(e => e.name)), [['club', 'member']]);
  // in MySQL the backslash does escape
  assert.deepEqual(colNames(sql.read("CREATE TABLE `t` (`a` varchar(9) DEFAULT 'it\\'s', `b` int)").entities[0]), ['a', 'b']);
});

test('SQL in: one ADD for several things, with or without brackets', () => {
  const d = sql.read(`CREATE TABLE a (id INT); CREATE TABLE b (id INT, a_id INT);
ALTER TABLE a ADD (CONSTRAINT pk_a PRIMARY KEY (id), extra VARCHAR2(5));
ALTER TABLE b ADD CONSTRAINT pk_b PRIMARY KEY (id), CONSTRAINT fk_b FOREIGN KEY (a_id) REFERENCES a (id);`);
  assert.deepEqual(d.entities.map(colNames), [['*id', 'extra'], ['*id']]);
  assert.equal(d.rels.length, 1);
});

test('SQL out: the examples and keywords as names run in SQLite', async (t) => {
  let sqlite;
  try { sqlite = await import('node:sqlite'); } catch (e) { return t.skip('this Node has no SQLite'); }
  const run = text => { const db = new sqlite.DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;' + text); return db; };
  const samples = new Function((await import('node:fs')).readFileSync(new URL('../samples.js', import.meta.url), 'utf8') + ';return ER_SAMPLES;')();
  for (const [name, s] of Object.entries(samples)) {
    const d = parse(s.text());
    assert.deepEqual(d.problems, [], name);
    const db = run(sql.write(d)), tables = db.prepare("select name from sqlite_master where type = 'table'").all().map(x => x.name);
    assert.ok(tables.length >= d.entities.length, name);
    // every pointer names the whole key of the table it points at
    for (const x of tables) {
      for (const f of db.prepare(`pragma foreign_key_list("${x}")`).all()) assert.ok(db.prepare(`pragma table_info("${f.table}")`).all().some(c => c.pk && c.name === f.to), `${name}: ${x}.${f.from}`);
    }
  }
  for (const word of 'order group user table transaction commit add if escape index values check to'.split(' ')) assert.doesNotThrow(() => run(sql.write(parse(`ENTITY ${word}: *id, ${word}`))), word);
});
