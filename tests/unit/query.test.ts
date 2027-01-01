import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { renderQueryResult } from '../../src/core/query-html';
import { parseQuery } from '../../src/core/query-parser';
import { runQuery } from '../../src/core/query-run';
import { toText } from '../../src/core/query-values';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { buildHandoff } from '../../src/export/handoff';

const config = parseProjectConfig(JSON.stringify({
  schema_version: 1, project_id: 'queries', language: 'zh_tw', name_field: 'name',
  types: {
    ship: { label: '船', prefix: 'shp', directory: 'notes/ships' },
    port: { label: '港口', prefix: 'prt', directory: 'notes/ports' },
  },
}));

function createIndex(files: Record<string, string>): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(files).map(([path, fields]) => {
    const id = path.slice(path.lastIndexOf('/') + 1, -3);
    const type = id.startsWith('shp') ? 'ship' : 'port';
    return parseEntryFile(
      { path, text: `---\nid: ${id}\ntype: ${type}\n${fields}\n---\n\n` }, config);
  }));
}

const harbor = createIndex({
  'notes/ports/prt_east.md': 'name: 東港\ndepth: 9',
  'notes/ships/old/shp_c.md': 'name: 丙\nbuilt: 1999-12-31\nports: [prt_east, prt_lost]\nsize: 30',
  'notes/ships/shp_a.md': 'name: 甲\nbuilt: 2026-01-05\nports: [prt_east]\nsize: 200\ncrew: {cook: 老陳}',
  'notes/ships/shp_b.md': 'name: 乙\nbuilt: 2025-07\nsize: "30"\nFlag Color: 紅\nfrom: prt_east',
});

function read(source: string) {
  const { query, problem } = parseQuery(source);
  ok(query, JSON.stringify(problem));
  return query;
}

/** IDs without their prefix or values of a group, followed by the values of each column. */
function list(source: string, index = harbor, now?: Date): string[] {
  return runQuery(index, read(source), now).rows.map(({ entry, key, values }) =>
    [entry ? entry.id!.slice(4) : toText(key), ...values.map(toText)].join('|'));
}

function where(condition: string, now?: Date): string {
  return list('LIST WHERE ' + condition, harbor, now).join(' ');
}

function fail(source: string) {
  const { code, text, line, column } = parseQuery(source).problem!;
  return [code, text, line, column];
}

test('a query names its columns, folder, conditions, order and limit', () => {
  const { rows, ...table } = runQuery(harbor, read(
    'table name as 名稱, built AS "下水 日期", size\n// 只看現役的船\nfrom "notes/ships/"\n' +
    'where size\nsort size desc, name asc\nlimit 2'));
  deepStrictEqual(table, { kind: 'table', showsEntry: true, titles: ['名稱', '下水 日期', 'size'] });
  // Texts come after numbers, because values of different kinds are ordered by kind.
  deepStrictEqual(rows.map(({ entry }) => entry!.id), ['shp_b', 'shp_a']);
  strictEqual(read('TABLE WITHOUT ID name').showsEntry, false);
  deepStrictEqual(list('LIST size FROM "notes/ports"'), ['east|']);
  // Steps run as written.
  deepStrictEqual(list('LIST FROM "notes/ships" LIMIT 1 SORT name DESC'), ['c']);
  deepStrictEqual(read('TABLE\n  contains(ports,\n    "x")').columns[0]!.title,
    'contains(ports, "x")');
});

test('folders can be combined and only match whole names', () => {
  deepStrictEqual(list('LIST FROM "notes/ships"'), ['c', 'a', 'b']);
  deepStrictEqual(list('LIST FROM "notes/ship"'), []);
  deepStrictEqual(list('LIST FROM "notes/ships" AND -"notes/ships/old"'), ['a', 'b']);
  deepStrictEqual(list('LIST FROM "notes/ports" OR ("notes/ships/old")'), ['east', 'c']);
  deepStrictEqual(list('LIST FROM "notes/ships/shp_a"'), ['a']);
  strictEqual(list('LIST FROM ""').length, 4);
});

test('values are compared by kind, and missing ones cause no error', () => {
  strictEqual(where('size = 30'), 'c');
  strictEqual(where('size = "30"'), 'b');
  strictEqual(where('size > 30 AND type = "ship"'), 'a b');
  strictEqual(where('nothing.at.all = null AND lower(nothing) = null'), 'east c a b');
  strictEqual(where('!built'), 'east');
  strictEqual(where('nothing != "x" AND !contains(nothing, "x")'), 'east c a b');
  strictEqual(where('built >= date(2025-07-01)'), 'a b');
  strictEqual(where('built = date("2026-01-05")'), 'a');
  strictEqual(where('built = date(today)', new Date(2026, 0, 5, 23, 30)), 'a');
  strictEqual(where('ports = ["prt_east"]'), 'a');
  strictEqual(where('crew.cook = "老陳" OR row["Flag Color"] = "紅"'), 'a b');
  strictEqual(where('flag-color = "紅"'), 'b');
  strictEqual(where('ports[1] = "prt_lost"'), 'c');
  strictEqual(where('constructor OR row["__proto__"]'), '');
  strictEqual(where('file.name = "shp_a" OR file.path = "notes/ports/prt_east.md"'), 'east a');
  // Dataview reads these from left to right, so AND does not come first.
  strictEqual(where('size = 200 OR size = 30 AND name = "丙"'), 'c');
  strictEqual(where('size = 200 OR (size = 30 AND name = "丙")'), 'c a');
});

test('functions work on texts and lists', () => {
  strictEqual(where('contains(ports, "prt_lost")'), 'c');
  strictEqual(where('contains(ports, "lost")'), 'c');
  strictEqual(where('econtains(ports, "lost")'), '');
  strictEqual(where('icontains(id, "SHP_A")'), 'a');
  strictEqual(where('contains(["甲", "乙"], name)'), 'a b');
  strictEqual(where('contains(crew, "cook")'), 'a');
  strictEqual(where('length(ports) = 2'), 'c');
  strictEqual(where('startswith(name, "東") OR endswith(id, "_b")'), 'east b');
  deepStrictEqual(list('LIST join(default(ports, "無"), "、")'),
    ['east|無', 'c|prt_east、prt_lost', 'a|prt_east', 'b|無']);
  deepStrictEqual(list('LIST choice(size = 200, upper("big"), "-") FROM "notes/ships"'),
    ['c|-', 'a|BIG', 'b|-']);
});

test('names of the project language are sorted its way', () => {
  // By strokes: 乙 1, 丙 5, 甲 5, 東 8.
  const names = list('LIST name SORT name').map((item) => item.split('|')[1]);
  strictEqual(names[0], '乙');
  strictEqual(names[3], '東港');
});

test('fields can have the name of a command', () => {
  deepStrictEqual(list('TABLE from, size FROM "notes/ships" WHERE from = "prt_east"'),
    ['b|prt_east|30']);
  deepStrictEqual(list('TABLE from\nFROM "notes/ships"\nWHERE from'), ['b|prt_east']);
  deepStrictEqual(list('LIST WHERE contains(from, "prt") SORT from ASC'), ['b']);
});

test('problems name their place and never give partial results', () => {
  deepStrictEqual(fail(' \n// 空的\n'), ['query-empty', '', 3, 1]);
  deepStrictEqual(fail('SHOW name'), ['kind-unknown', 'SHOW', 1, 1]);
  deepStrictEqual(fail('TASK'), ['unsupported', 'TASK', 1, 1]);
  deepStrictEqual(fail('LIST\nWHERE map(ports, (p) => p)'), ['function-unknown', 'map', 2, 7]);
  deepStrictEqual(fail('LIST\nWHERE contains(ports, (p) => p)'), ['unsupported', '=>', 2, 27]);
  deepStrictEqual(fail('LIST\nGROUP type'), ['unexpected', 'type', 2, 7]);
  deepStrictEqual(fail('LIST name\nGROUP type'), ['unexpected', 'type', 2, 7]);
  deepStrictEqual(fail('LIST\nGROUP BY'), ['query-incomplete', '', 2, 9]);
  deepStrictEqual(fail('LIST\nFLATTEN'), ['query-incomplete', '', 2, 8]);
  deepStrictEqual(fail('LIST GROUP BY type ASC'), ['unexpected', 'ASC', 1, 20]);
  deepStrictEqual(fail('LIST GROUP BY type FROM "notes"'), ['from-misplaced', 'FROM', 1, 20]);
  deepStrictEqual(fail('LIST filter(ports)'), ['argument-count', 'filter', 1, 6]);
  deepStrictEqual(fail('LIST filter()'), ['argument-count', 'filter', 1, 6]);
  deepStrictEqual(fail('LIST filter(ports, (p) => p, 1)'), ['argument-count', 'filter', 1, 6]);
  deepStrictEqual(fail('LIST filter(ports, p => p)'), ['condition-expected', 'filter', 1, 20]);
  deepStrictEqual(fail('LIST filter(ports, "x")'), ['condition-expected', 'filter', 1, 20]);
  deepStrictEqual(fail('LIST filter(ports, (this) => 1)'), ['unexpected', 'this', 1, 21]);
  deepStrictEqual(fail('LIST filter(ports, (p) => p'), ['query-incomplete', '', 1, 28]);
  deepStrictEqual(fail('LIST link()'), ['argument-count', 'link', 1, 6]);
  deepStrictEqual(fail('LIST rows.file.mtime\nGROUP BY type'), ['unsupported', 'file.mtime', 1, 11]);
  deepStrictEqual(fail('LIST\nFLATTEN rows.file AS f'), ['unsupported', 'file', 2, 14]);
  deepStrictEqual(fail('LIST FROM #tag'), ['unsupported', '#', 1, 11]);
  deepStrictEqual(fail('LIST FROM [[港]]'), ['unsupported', '[[ ]]', 1, 11]);
  deepStrictEqual(fail('LIST WHERE file.mtime'), ['unsupported', 'file.mtime', 1, 12]);
  deepStrictEqual(fail('LIST WHERE this.id = id'), ['unsupported', 'this', 1, 12]);
  deepStrictEqual(fail('LIST size + 1'), ['unsupported', '+', 1, 11]);
  deepStrictEqual(fail('LIST WHERE regexmatch("a", name)'), ['function-unknown', 'regexmatch', 1, 12]);
  deepStrictEqual(fail('LIST WHERE constructor(1)'), ['function-unknown', 'constructor', 1, 12]);
  deepStrictEqual(fail('LIST WHERE contains(ports)'), ['argument-count', 'contains', 1, 12]);
  deepStrictEqual(fail('LIST\nWHERE name = "甲'), ['text-unclosed', '"甲', 2, 14]);
  deepStrictEqual(fail('LIST\nWHERE name = “甲”'), ['unexpected', '“', 2, 14]);
  deepStrictEqual(fail('TABLE name， size'), ['unexpected', '，', 1, 11]);
  deepStrictEqual(fail('TABLE name size'), ['unexpected', 'size', 1, 12]);
  deepStrictEqual(fail('LIST FROM notes/ships'), ['folder-expected', 'notes', 1, 11]);
  deepStrictEqual(fail('LIST FROM'), ['query-incomplete', '', 1, 10]);
  deepStrictEqual(fail('LIST WHERE (name'), ['query-incomplete', '', 1, 17]);
  deepStrictEqual(fail('LIST WHERE size FROM "notes"'), ['from-misplaced', 'FROM', 1, 17]);
  deepStrictEqual(fail('LIST LIMIT "3"'), ['limit-invalid', '3', 1, 12]);
  deepStrictEqual(fail('LIST WHERE built > date(2026-02-30)'), ['date-invalid', '2026-02-30', 1, 25]);
  strictEqual(fail('LIST WHERE ' + '('.repeat(20000))[0], 'too-deep');
  strictEqual(fail('LIST WHERE ' + '!'.repeat(20000) + 'name')[0], 'too-deep');
});

test('entries are grouped by a value, and lists become rows', () => {
  // Groups are sorted by their value. A missing value comes first.
  deepStrictEqual(list('LIST rows.name GROUP BY type'), ['port|東港', 'ship|丙, 甲, 乙']);
  deepStrictEqual(list('LIST length(rows) group by size as 大小'), ['|1', '30|1', '200|1', '30|1']);
  deepStrictEqual(list('LIST 大小 GROUP BY size AS 大小 WHERE key = 大小'), ['|', '30|30', '200|200', '30|30']);
  // One ship can call at two ports. Without `AS` the items replace the list.
  deepStrictEqual(list('LIST ports FROM "notes/ships" FLATTEN ports'),
    ['c|prt_east', 'c|prt_lost', 'a|prt_east', 'b|']);
  deepStrictEqual(list('LIST rows.file.name FLATTEN ports AS port WHERE port GROUP BY port'),
    ['prt_east|shp_c, shp_a', 'prt_lost|shp_c']);
  // The fields of an entry are not those of its group.
  deepStrictEqual(list('TABLE name, file.link, row.name, rows[0].name, rows[9].name GROUP BY type'),
    ['port||||東港|', 'ship||||丙|']);
  deepStrictEqual(list('LIST length(rows) GROUP BY type GROUP BY length(rows) AS n'), ['1|1', '3|1']);
  deepStrictEqual(list('LIST r.file.link FROM "notes/ships" GROUP BY type FLATTEN rows AS r LIMIT 2'),
    ['ship|丙', 'ship|甲']);
  const { groupTitle, rows } = runQuery(harbor, read('TABLE length(rows) GROUP BY type AS 類型'));
  deepStrictEqual([groupTitle, rows.some(({ entry }) => entry)], ['類型', false]);
  // A field can still be called `group`.
  deepStrictEqual(list('LIST group WHERE group SORT group'), []);
});

test('filter, list and link work with missing and unusual values', () => {
  deepStrictEqual(list('LIST filter(ports, (p) => p != "prt_lost") FROM "notes/ships"'),
    ['c|prt_east', 'a|prt_east', 'b|']);
  deepStrictEqual(list('LIST length(filter(size, (s) => s)) LIMIT 1'), ['east|0']);
  // The name hides a field only within the condition, and other fields can be read there.
  deepStrictEqual(list('LIST filter(["甲", "丙"], (Size) => Size = name AND size > 30) WHERE size = 200'),
    ['a|甲']);
  deepStrictEqual(list('LIST filter([1, 2, 3], (a) => filter([2, 3], (b) => a = b))[0] LIMIT 1'),
    ['east|2']);
  deepStrictEqual(list('LIST length(list(id, size, list())) LIMIT 1'), ['east|3']);
  deepStrictEqual(list('LIST rows.name GROUP BY type WHERE filter(rows, (row) => row.size = 200)'),
    ['ship|丙, 甲, 乙']);
  const links = 'list(link("prt_east"), link("notes/ports/prt_east.md", "港"), link(file.link, "己"), ' +
    'link("prt_lost"), link("prt_lost", "舊港"), link(nothing, "x"), link("prt_east", nothing))';
  deepStrictEqual(list(`LIST ${links} WHERE id = "shp_a"`), ['a|東港, 港, 己, prt_lost, 舊港, , 東港']);
  strictEqual(where('link("prt_east", "港") = file.link'), 'east');
  strictEqual(where('contains(list(row), "ports")'), 'c a');
});

const COUNTS = `TABLE WITHOUT ID link(port.file.link, port.name) AS 港口, ` +
  `length(filter(rows.type, (t) => t = "ship")) AS 船數
FROM "notes/ports" OR "notes/ships"
FLATTEN choice(type = "port", list(id), ports) AS port_id
GROUP BY port_id
FLATTEN filter(rows, (r) => r.type = "port")[0] AS port
WHERE port
SORT port.name ASC`;

test('references to each entry can be counted', () => {
  const files = {
    'notes/ports/prt_a.md': 'name: A',
    'notes/ports/prt_b.md': 'name: B',
    'notes/ports/prt_c.md': 'name: C',
    'notes/ships/shp_both.md': 'name: 1\nports: [prt_a, prt_b]',
    'notes/ships/shp_one.md': 'name: 2\nports: [prt_a]',
    'notes/ships/shp_lost.md': 'name: 3\nports: [prt_gone]',
    'notes/ships/shp_empty.md': 'name: 4\nports: []',
    'notes/ships/shp_blank.md': 'name: 5\nports:',
    'notes/ships/shp_none.md': 'name: 6',
  };
  const count = (index: ProjectIndex) =>
    runQuery(index, read(COUNTS)).rows.map(({ values }) => values.map(toText).join(' '));
  deepStrictEqual(count(createIndex(files)), ['A 2', 'B 1', 'C 0']);
  deepStrictEqual(count(createIndex({ ...files, 'notes/ships/shp_new.md': 'ports: [prt_c]' })),
    ['A 2', 'B 1', 'C 1']);
  deepStrictEqual(count(createIndex({})), []);
});

test('groups are shown with links and without tags of their own', () => {
  const index = createIndex({
    'notes/ports/prt_a.md': 'name: <b>甲</b>\nkind: "<i>"',
    'notes/ports/prt_b.md': 'name: 乙\nnext: prt_a',
  });
  const render = (source: string) => renderQueryResult(
    runQuery(index, read(source)), index, { entry: '條目', empty: '沒有' }, ({ path }) => '/' + path);
  const link = (id: string, name: string) =>
    `<a href="/notes/ports/${id}.md" data-href="/notes/ports/${id}.md" ` +
    `title="notes/ports/${id}.md">${name}</a>`;
  const name = '&#60;b&#62;甲&#60;/b&#62;';
  // An ID as the value of a group becomes a link, like in any other field.
  strictEqual(render('TABLE length(rows) AS 數量 GROUP BY next AS "<u>"'),
    '<table><thead><tr><th>&#60;u&#62; (2)</th><th>數量</th></tr></thead><tbody>' +
    `<tr><td>-</td><td>1</td></tr><tr><td>${link('prt_a', name)}</td><td>1</td></tr></tbody></table>`);
  strictEqual(render('LIST rows WHERE kind GROUP BY kind'),
    `<ul><li>&#60;i&#62;: ${link('prt_a', name)}</li></ul>`);
  strictEqual(render('LIST WITHOUT ID link(next, "<s>") WHERE next'),
    `<ul><li>${link('prt_a', '&#60;s&#62;')}</li></ul>`);
});

test('entries cannot add tags to the page, and IDs become links', () => {
  const index = createIndex({
    'notes/ports/prt_a.md': 'name: <img src=x onerror=1>\nnote: "<script>1</script>\\n二"',
    'notes/ports/prt_b.md': 'name: 乙\nnote: [prt_a, prt_none]\n"<b>": {"<i>": 1}',
  });
  const render = (source: string) => renderQueryResult(
    runQuery(index, read(source)), index, { entry: '條目', empty: '沒有<' }, ({ path }) => '/"' + path);
  const table = render('TABLE id, note, row["<b>"] AS "<u>"');
  strictEqual(/<(?:img|script|b|i|u)\b/.test(table), false, table);
  ok(table.includes('<th>條目 (2)</th>') && table.includes('<br>二'));
  ok(table.includes('<td>prt_a</td>'), 'the own ID stays');
  ok(table.includes('<li><a href="/&#34;notes/ports/prt_a.md"') && table.includes('<li>prt_none</li>'));
  strictEqual(render('LIST WITHOUT ID name WHERE id = "prt_b"'), '<ul><li>乙</li></ul>');
  strictEqual(render('LIST FROM "nowhere"'), '<p><em>沒有&#60;</em></p>');
});

test('entries of another project with the same ID stay out', async () => {
  const load = async (name: string) =>
    (await new ProjectIndexes().get(join('tests/fixtures', name)))!;
  const [fog, star] = [await load('fog-harbor'), await load('star-harbor')];
  const shared = fog.entries.find(({ id }) => star.entriesById.has(id))!;
  for (const index of [fog, star]) {
    const { rows } = runQuery(index, read(`LIST WHERE id = "${shared.id}"`));
    deepStrictEqual(rows.map(({ entry }) => entry), index.entriesById.get(shared.id));
  }
});

test('a handoff carries the query as written, not its result', async () => {
  const index = (await new ProjectIndexes().get('tests/fixtures/fog-harbor'))!;
  const secret = index.entries.find(({ externalUse }) => externalUse === 'forbidden')!;
  const query = '```dataview\nLIST WHERE external_use = "forbidden"\n```';
  deepStrictEqual(runQuery(index, read('LIST WHERE external_use = "forbidden"')).rows
    .some(({ entry }) => entry === secret), true);
  const page = parseEntryFile({
    path: 'notes/page.md',
    text: `---\nid: fct_page\ntype: fact\nstatus: spec\nname: 清單\n---\n\n${query}\n`,
  }, index.config);
  const extended = buildProjectIndex('root', index.config,
    [...index.entries.map((entry) => ({ path: entry.path, entry, diagnostics: [] })), page]);
  const task = { ...createTask(), pinned: ['fct_page'] };
  const handoff = buildHandoff(
    extended, task, buildContext(extended, task, { text: '' }), []);
  ok(handoff.task.includes('LIST WHERE external_use'), handoff.task);
  strictEqual(JSON.stringify(handoff).includes(secret.name), false);
});

test('2,000 entries are listed without a noticeable wait', (t) => {
  const index = createIndex(Object.fromEntries(Array.from({ length: 2000 }, (_, at) =>
    [`notes/ships/shp_${at}.md`, `name: 船${at}\nsize: ${at % 97}\nports: [prt_${at % 7}]`])));
  const query = read('TABLE name, size, ports WHERE contains(ports, "prt_3") OR size > 10 ' +
    'SORT size DESC, name ASC');
  const start = performance.now();
  const result = runQuery(index, query);
  const ran = performance.now();
  renderQueryResult(result, index, { entry: '', empty: '' }, ({ path }) => path);
  t.diagnostic(`query ${Math.round(ran - start)} ms, page ${Math.round(performance.now() - ran)} ms`);
  ok(result.rows.length > 1700);
});

test('2,000 entries are grouped without a noticeable wait', (t) => {
  const index = createIndex(Object.fromEntries(Array.from({ length: 2000 }, (_, at) => at < 200
    ? [`notes/ports/prt_${at}.md`, `name: 港${at}`]
    : [`notes/ships/shp_${at}.md`, `name: 船${at}\nports: [prt_${at % 200}, prt_${at % 7}]`])));
  const query = read(COUNTS);
  const start = performance.now();
  const { rows } = runQuery(index, query);
  t.diagnostic(`groups ${Math.round(performance.now() - start)} ms`);
  strictEqual(rows.length, 200);
  strictEqual(rows.reduce((sum, { values }) => sum + Number(values[1]), 0), 3600);
});

test('the built-in Markdown extension is told to use the queries', () => {
  const { contributes } = JSON.parse(readFileSync('package.json', 'utf8')) as
    { contributes: Record<string, unknown> };
  strictEqual(contributes['markdown.markdownItPlugins'], true);
});
