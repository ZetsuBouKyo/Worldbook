import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { searchEntries } from '../../src/core/entry-search';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const config = parseProjectConfig(`schema_version: 1
project_id: snow-test
language: zh_tw
name_field: title
types:
  character:
    label: 角色
    prefix: chr
    directory: characters
    references:
      friends: {target: character, many: true}
`);

function build(entries: Record<string, string>) {
  return buildProjectIndex('root', config, Object.entries(entries).map(([id, fields]) =>
    parseEntryFile({
      path: 'characters/' + id + '.md',
      text: '---\nid: ' + id + '\ntype: character\n' + fields + '\n---\n\n外面正在下雪。\n',
    }, config)));
}

function found(index: ReturnType<typeof build>, query: string) {
  return searchEntries(index, query).map(({ entry, field, value }) => [entry.id, field, value]);
}

const index = build({
  chr_a: 'title: 雪',
  chr_b: 'title: 雪',
  chr_c: 'title: 下雪的人',
  chr_d: 'title: 守門人\naliases: [雪中客]\nformer_names: [Ｓｎｏｗ Keeper]',
  chr_e: 'title: ""',
  chr_f: 'title: 港務長',
});

test('finds names, aliases, former names and IDs, and says which one matched', () => {
  deepStrictEqual(found(index, '港務'), [['chr_f', 'name', '港務長']]);
  deepStrictEqual(found(index, '雪中'), [['chr_d', 'alias', '雪中客']]);
  deepStrictEqual(found(index, ' snow keeper '), [['chr_d', 'former-name', 'Ｓｎｏｗ Keeper']]);
  deepStrictEqual(found(index, 'CHR_F'), [['chr_f', 'id', 'chr_f']]);
  deepStrictEqual(found(index, 'chr_e'), [['chr_e', 'id', 'chr_e']]);
  deepStrictEqual(found(index, '不存在'), []);
  strictEqual(found(index, '  ').length, 6);
});

test('lists every entry sharing a name, before partial matches', () => {
  deepStrictEqual(found(index, '雪').map(([id]) => id), ['chr_a', 'chr_b', 'chr_d', 'chr_c']);
});

test('short words in names or text never create a relation', () => {
  const before = JSON.stringify(index);
  searchEntries(index, '雪');
  strictEqual(JSON.stringify(index), before);
  // Every body mentions 下雪. Searching 雪 does not list them, and a longer phrase only
  // produces candidates marked as text.
  strictEqual(found(index, '雪').some(([, field]) => field === 'text'), false);
  deepStrictEqual(new Set(found(index, '正在下雪').map(([, field]) => field)), new Set(['text']));
  for (const entry of index.entries) {
    deepStrictEqual(entry.references.flatMap(({ values }) => values), []);
  }
});

test('searching one P1 project never returns entries of the other', async () => {
  const indexes = new ProjectIndexes();
  const fog = (await indexes.get('tests/fixtures/fog-harbor'))!;
  const star = (await indexes.get('tests/fixtures/star-harbor'))!;
  strictEqual(searchEntries(fog, '紅信使')[0]?.entry.name, '送信人');
  deepStrictEqual(searchEntries(fog, '軌道信差'), []);
  strictEqual(searchEntries(star, '軌道信差')[0]?.entry.name, '送信人');
  deepStrictEqual(searchEntries(star, '紅信使'), []);
  for (const project of [fog, star]) {
    const matches = searchEntries(project, 'chr_7km2x9qp4n8h');
    // Other entries of this project only mention the ID in their text.
    deepStrictEqual(matches.filter(({ field }) => field !== 'text').length, 1);
    strictEqual(matches.every(({ entry }) => project.entries.includes(entry)), true);
    strictEqual(matches[0]!.entry, project.entriesById.get('chr_7km2x9qp4n8h')![0]);
  }
});

test('finds configured search fields, and ignores the same fields when not configured', () => {
  const parse = (searchFields: string[], fields: string) => {
    const project = { ...config, searchFields };
    return buildProjectIndex('root', project, [parseEntryFile({
      path: 'characters/chr_a.md',
      text: '---\nid: chr_a\ntype: character\ntitle: 送信人\n' + fields + '\n---\n',
    }, project)]);
  };
  const named = parse(['name_en', 'name_ja'], 'name_en: Night Courier\nname_ja: ""');
  const matches = searchEntries(named, 'courier');
  deepStrictEqual(matches.map(({ field, key, value }) => [field, key, value]),
    [['search-field', 'name_en', 'Night Courier']]);
  strictEqual(named.entries[0]!.name, '送信人');
  deepStrictEqual(searchEntries(parse([], 'name_en: Night Courier'), 'courier'), []);
});
