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

/** IDs without their prefix, followed by the values of each column. */
function list(source: string, index = harbor, now?: Date): string[] {
  return runQuery(index, read(source), now).rows.map(({ entry, values }) =>
    [entry.id.slice(4), ...values.map(toText)].join('|'));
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
  deepStrictEqual(rows.map(({ entry }) => entry.id), ['shp_b', 'shp_a']);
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
  deepStrictEqual(fail('LIST\nGROUP BY type'), ['unsupported', 'GROUP BY', 2, 1]);
  deepStrictEqual(fail('LIST\nFLATTEN ports'), ['unsupported', 'FLATTEN', 2, 1]);
  deepStrictEqual(fail('LIST\nWHERE any(map(ports, (p) => p = "x"))'), ['unsupported', '=>', 2, 26]);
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

test('the built-in Markdown extension is told to use the queries', () => {
  const { contributes } = JSON.parse(readFileSync('package.json', 'utf8')) as
    { contributes: Record<string, unknown> };
  strictEqual(contributes['markdown.markdownItPlugins'], true);
});
