import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { changeType } from '../../src/core/entry-type';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { findBrokenPaths, findNewProblems } from '../../src/narrative/type-change';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: tides
language: zh_tw
name_field: title
types:
  event:
    label: 事件
    prefix: evt
    directory: notes/events
    references:
      after: {target: event, many: true, story_order: true}
      cast: {target: character, many: true}
  idea: {label: 靈感, prefix: ide, directory: notes/ideas}
  character: {label: 角色, prefix: chr, directory: notes/people/main}
`);

/** Each file is `path: text`, with the front matter written as in the file. */
function load(files: Record<string, string>) {
  const index = buildProjectIndex('root', CONFIG,
    Object.entries(files).map(([path, text]) => parseEntryFile({ path, text }, CONFIG)));
  return { index, get: (path: string) => index.entries.find((entry) => entry.path === path)! };
}

function apply(fields: string, type = 'event'): string | undefined {
  const markdown = '---\n' + fields + '---\n\ntype: 內文\n';
  const edit = changeType(markdown, type);
  if (!edit) {
    return undefined;
  }
  const result = markdown.slice(0, edit.start) + edit.text + markdown.slice(edit.end);
  ok(result.endsWith('---\n\ntype: 內文\n'));
  return result.slice(4, -'---\n\ntype: 內文\n'.length);
}

test('changing the type keeps everything else as written', () => {
  strictEqual(apply('id: ide_a # 永久\ntype: "idea" # 先記著\ncustom:  [1,  2]\n'),
    'id: ide_a # 永久\ntype: event # 先記著\ncustom:  [1,  2]\n');
  strictEqual(apply('type:\nid: a\n'), 'type: event\nid: a\n');
  strictEqual(apply('id: a\r\n'), 'id: a\r\ntype: event\r\n');
  strictEqual(apply('id: a\ntype: idea\n', 'true'), 'id: a\ntype: "true"\n');
});

test('the type stays when the result would not be certain', () => {
  strictEqual(apply('type: &kind idea\ncopy: *kind\n'), undefined);
  strictEqual(apply('type: [idea]\n'), undefined);
  strictEqual(apply('type: [\n'), undefined);
  strictEqual(changeType('# 沒有欄位\n', 'event'), undefined);
});

test('lists only the problems that the change adds', () => {
  const actor = '---\nid: chr_a\ntype: character\n---\n';
  const { index, get } = load({
    'notes/people/main/a.md': actor,
    'notes/events/one.md': '---\nid: evt_1\ntype: event\ncast: [chr_a, chr_lost]\n---\n[[chr_a]]\n',
    'notes/events/damaged.md': '---\nid: [\n---\n',
    'notes/events/two.md': '---\nid: evt_2\ntype: event\nafter: [damaged]\n---\n',
  });
  const plan = (type: string) => findNewProblems(index, get('notes/people/main/a.md'),
    { path: 'notes/moved/a.md', text: actor.replace('type: character', 'type: ' + type) })
    .map(({ path, diagnostics }) => [path, ...diagnostics.map(({ code, field }) => [code, field])]);
  // The lost ID and the damaged file were there before. A link in the text accepts every type.
  deepStrictEqual(plan('event'), [['notes/events/one.md', ['reference-type-mismatch', 'cast']]]);
  deepStrictEqual(plan('character'), []);

  // Problems of the entry itself count as well, such as a field that only now has a meaning.
  const idea = '---\nid: ide_a\ntype: idea\ncast: [evt_1]\n---\n';
  const other = load({
    'notes/ideas/a.md': idea, 'notes/events/one.md': '---\nid: evt_1\ntype: event\n---\n',
  });
  deepStrictEqual(findNewProblems(other.index, other.get('notes/ideas/a.md'),
    { path: 'notes/events/a.md', text: idea.replace('type: idea', 'type: event') })
    .map(({ path, diagnostics }) => [path, diagnostics.map(({ code }) => code)]),
  [['notes/events/a.md', ['reference-type-mismatch']]]);
});

test('finds links by path that a move breaks, and no others', () => {
  const { index, get } = load({
    'notes/ideas/a.md': '---\nid: ide_a\ntype: idea\n---\n' + [
      '見 [乙](../events/b.md) 與 ![圖](img/鐘%20樓.png "塔")。',
      '[自己](a.md#開頭) [標題](#開頭) [網頁](https://example.com/a.md) [根](/notes/events/b.md)',
      '`[碼](../events/b.md)` <!-- [註](x.md) --> [[evt_b]]',
      '[乙]: <../events/b.md>',
      '<img alt="x" src="img/b.png">',
    ].join('\n'),
    'notes/events/b.md': '---\nid: evt_b\ntype: event\n---\n' +
      '[甲](../ideas/a.md#開頭) [甲](/notes/ideas/a.md) [丙](../ideas/c.md)\r\n[甲](<../ideas/A.md>)\r\n',
  });
  const list = (path: string) => findBrokenPaths(index, get('notes/ideas/a.md'), path)
    .map(({ entry, target, line, column }) => [entry.id, target, line, column]);
  // Both folders are equally deep, so links to other folders still work.
  const incoming = [
    ['evt_b', '../ideas/a.md#開頭', 5, 5], ['evt_b', '/notes/ideas/a.md', 5, 27],
    ['evt_b', '../ideas/A.md', 6, 6],
  ];
  const images = [['ide_a', 'img/鐘%20樓.png', 5, 30], ['ide_a', 'img/b.png', 9, 19]];
  const sort = (rows: unknown[][]) => rows.map((row) => row.join(' ')).sort();
  deepStrictEqual(sort(list('notes/events/a.md')), sort([...incoming, ...images]));
  deepStrictEqual(sort(list('notes/people/main/a.md')), sort([
    ...incoming, ...images, ['ide_a', '../events/b.md', 5, 7], ['ide_a', '../events/b.md', 8, 7],
  ]));
  deepStrictEqual(list('notes/ideas/a.md'), []);
});
