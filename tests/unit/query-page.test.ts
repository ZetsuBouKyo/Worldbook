import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { searchEntries } from '../../src/core/entry-search';
import type { ProjectIndex } from '../../src/core/project-index';
import { renderQueryResult } from '../../src/core/query-html';
import { readQueryPage } from '../../src/core/query-page';
import { parseQuery } from '../../src/core/query-parser';
import { findUnreadFolder, runQuery } from '../../src/core/query-run';
import { toText } from '../../src/core/query-values';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { buildHandoff } from '../../src/export/handoff';

const CONFIG = `schema_version: 1
project_id: pages
language: zh_tw
name_field: name
exclude: [notes/todo/old, notes/hidden]
types:
  ship: {label: 船, prefix: shp, directory: notes/ships}
`;

const FILES = {
  'notes/ships/shp_a.md': '---\nid: shp_a\ntype: ship\nname: 甲\n---\n\n',
  'notes/todo/001_sail.md': '---\nid: T-001\nstatus: ready\nship: shp_a\n---\n\n## 小節\n\n# 補帆布\n',
  'notes/todo/002_rope.md': '---\nid: T-002\nstatus: done\n---\n\n# 換纜繩\n',
  'notes/todo/deep/plain.md': '沒有標題\n',
  'notes/todo/broken.md': '---\nstatus: [ready\n---\n\n# 寫壞了\n',
  'notes/todo/old/003_gone.md': '# 舊的\n',
  'notes/other/note.md': '# 其他\n',
};

function createProject(t: TestContext, setting: string, files: Record<string, string> = FILES) {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-pages-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('.worldbook/config.yaml', CONFIG + setting);
  Object.entries(files).forEach(([path, text]) => write(path, text));
  return { root, write };
}

function list(index: ProjectIndex, source: string): string[] {
  return runQuery(index, parseQuery(source).query!).rows.map(({ key, values }) =>
    [key, ...values].map(toText).join('|'));
}

const TODO = 'query_directories: [notes/todo]\n';

test('files of listed folders can be queried without being entries', async (t) => {
  const { root } = createProject(t, TODO);
  const index = (await new ProjectIndexes().get(root))!;
  deepStrictEqual(list(index, 'TABLE id, status FROM "notes/todo"'), [
    '補帆布|T-001|ready', '換纜繩|T-002|done', '寫壞了||', 'plain||']);
  deepStrictEqual(list(index, 'LIST FROM "notes/todo" WHERE id AND status != "done"'), ['補帆布']);
  // Everything is listed by path, and a file that is not listed in the settings stays out.
  deepStrictEqual(list(index, 'LIST file.name'),
    ['甲|shp_a', '補帆布|001_sail', '換纜繩|002_rope', '寫壞了|broken', 'plain|plain']);
  deepStrictEqual(list(index, 'LIST WITHOUT ID link("002_rope") WHERE id = "T-001"'),
    ['補帆布|換纜繩']);
  const html = renderQueryResult(
    runQuery(index, parseQuery('TABLE id, ship WHERE id = "T-001"').query!), index,
    { entry: '', empty: '' }, ({ path }) => path);
  ok(html.includes('href="notes/todo/001_sail.md"') && html.includes('<td>T-001</td>'), html);
  ok(html.includes('href="notes/ships/shp_a.md"'), html);
});

test('without the setting, queries give what they gave before', async (t) => {
  const { root } = createProject(t, '');
  const index = (await new ProjectIndexes().get(root))!;
  deepStrictEqual([index.pages, list(index, 'LIST')], [[], ['甲']]);
  const { root: empty } = createProject(t, 'query_directories:\n');
  deepStrictEqual((await new ProjectIndexes().get(empty))!.pages, []);
});

test('only queries know the files', async (t) => {
  const { root } = createProject(t, TODO);
  const index = (await new ProjectIndexes().get(root))!;
  deepStrictEqual(index.entries.map(({ id }) => id), ['shp_a']);
  deepStrictEqual([...index.entriesById.keys()], ['shp_a']);
  deepStrictEqual(index.problems, []);
  deepStrictEqual(searchEntries(index, '補帆布'), []);
  const task = { ...createTask(), pinned: ['shp_a'] };
  const background = buildContext(index, task, { text: '補帆布 T-001' });
  const handoff = buildHandoff(index, task, background, []);
  strictEqual(/換纜繩|T-002|001_sail/.test(JSON.stringify(handoff)), false);
});

test('an entry is never listed twice, and comes first for its name', async (t) => {
  const { root } = createProject(t, 'query_directories: [notes, notes/todo, notes/ships]\n', {
    ...FILES,
    'notes/ships/draft.md': '# 沒有欄位\n',
    'notes/todo/shp_a.md': '---\nid: shp_a\n---\n\n# 同名\n',
  });
  const index = (await new ProjectIndexes().get(root))!;
  deepStrictEqual(list(index, 'LIST WHERE id = "shp_a"'), ['甲', '同名']);
  strictEqual(index.pages.some(({ path }) => path.startsWith('notes/ships/')), false);
  strictEqual(index.pages.some(({ path }) => path.startsWith('notes/todo/old/')), false);
  strictEqual(new Set(index.pages.map(({ path }) => path)).size, index.pages.length);
  deepStrictEqual(list(index, 'LIST WITHOUT ID link("shp_a") WHERE id = "T-001"'), ['補帆布|甲']);
  // The same ID in another file is no duplicate.
  strictEqual(index.entriesById.get('shp_a')!.length, 1);
});

test('the files follow every change', async (t) => {
  const { root, write } = createProject(t, TODO);
  const unsaved = new Map<string, string>();
  const indexes = new ProjectIndexes((path) => unsaved.get(path));
  const names = async (...paths: string[]) =>
    (await indexes.update(root, paths))!.pages.map(({ name }) => name).sort();
  await indexes.get(root);
  write('notes/todo/004_new.md', '# 新的\n');
  ok((await names('notes/todo/004_new.md')).includes('新的'));
  unsaved.set(join(root, 'notes/todo/004_new.md'), '# 還沒存檔\n');
  ok((await names('notes/todo/004_new.md')).includes('還沒存檔'));
  rmSync(join(root, 'notes/todo/004_new.md'));
  unsaved.clear();
  deepStrictEqual(await names('notes/todo/004_new.md'), ['plain', '補帆布', '寫壞了', '換纜繩'].sort());
  // A moved folder may be reported without its files.
  renameSync(join(root, 'notes/todo/deep'), join(root, 'notes/moved'));
  strictEqual((await names('notes/todo/deep')).includes('plain'), false);
  write('notes/todo/old/005.md', '# 排除\n');
  strictEqual((await names('notes/todo/old/005.md', 'notes/other/note.md')).length, 3);
});

test('a missing folder or a link in its place leaves the entries usable', async (t) => {
  const { root } = createProject(t, 'query_directories: [notes/none, notes/linked, notes/todo]\n');
  symlinkSync(join(root, 'notes/other'), join(root, 'notes/linked'), 'junction');
  const index = (await new ProjectIndexes().get(root))!;
  strictEqual(index.entries.length, 1);
  strictEqual(index.pages.length, 4);
});

test('the name is the first title, or the file name', () => {
  const name = (text?: string) => readQueryPage('a/b c.MD', text).name;
  strictEqual(name(), 'b c');
  strictEqual(name('## 小\n'), 'b c');
  strictEqual(name('\uFEFF# 一 #\r\n\r\n# 二'), '一');
  strictEqual(name('```\n# 不是\n```\n\n  # #12 是的'), '#12 是的');
  strictEqual(name('---\na: 1\n# 註解\n---\n\n# 標題'), '標題');
  for (const fields of ['- a', 'a: 1\na: 2', 'a: *b', '']) {
    deepStrictEqual(readQueryPage('a.md', `---\n${fields}\n---\n`).fields, {});
  }
});

test('an empty result says when its folder is not read', async (t) => {
  const { root } = createProject(t, TODO);
  const { config } = (await new ProjectIndexes().get(root))!;
  const find = (from: string) => findUnreadFolder(config, parseQuery('LIST ' + from).query!);
  for (const from of ['', 'FROM ""', 'FROM "notes"', 'FROM "notes/todo/deep"', 'FROM "notes/ships"',
    'FROM "notes/todo/001_sail"', 'FROM "notes/other" OR "notes/todo"', 'FROM -"notes/other"']) {
    strictEqual(find(from), undefined, from);
  }
  deepStrictEqual(find('FROM "notes/other"'), { path: 'notes/other' });
  deepStrictEqual(find('FROM "notes/todos" AND -"notes/todo"'), { path: 'notes/todos' });
  deepStrictEqual(find('FROM "notes/todo/old/a"'),
    { path: 'notes/todo/old/a', excluded: 'notes/todo/old' });
  deepStrictEqual(find('FROM "notes/hidden"'), { path: 'notes/hidden', excluded: 'notes/hidden' });
});

test('2,000 files are read and listed without a noticeable wait', async (t) => {
  const { root } = createProject(t, TODO, Object.fromEntries(Array.from({ length: 2000 }, (_, at) =>
    [`notes/todo/${at}.md`, `---\nid: T-${at}\nstatus: ${at % 2 ? 'done' : 'ready'}\n---\n\n# 工作 ${at}\n`])));
  const start = performance.now();
  const index = (await new ProjectIndexes().get(root))!;
  const loaded = performance.now();
  const rows = list(index, 'TABLE id FROM "notes/todo" WHERE status != "done" SORT id ASC');
  t.diagnostic(`read ${Math.round(loaded - start)} ms, query ${Math.round(performance.now() - loaded)} ms`);
  strictEqual(rows.length, 1000);
});
