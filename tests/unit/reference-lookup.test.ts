import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProjectIndex } from '../../src/core/project-index';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { findFrontMatterIds } from '../../src/core/front-matter-ids';
import { findHeadings, findSection } from '../../src/core/headings';
import { findRelatedEntries } from '../../src/core/related-entries';
import { findIdAt, resolveId, suggestReferences } from '../../src/core/reference-lookup';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const indexes = new ProjectIndexes();
const load = async (name: string) => (await indexes.get(join('tests/fixtures', name)))!;
const event = '---\nid: evt_new\ntype: event\n';

// The mark | shows the cursor. Returns the text after accepting each suggestion.
function accept(index: ProjectIndex, marked: string): string[] | undefined {
  const offset = marked.indexOf('¦');
  const text = marked.replace('¦', '');
  const result = suggestReferences(text, offset, index);
  return result?.items.map(({ insertText }) =>
    text.slice(0, result.start) + insertText + text.slice(result.end));
}

test('suggests only the target type of the same project and writes the plain ID', async () => {
  const names = async (project: string) => {
    const text = event + 'participants: [chr_]\n---\n';
    return suggestReferences(text, text.indexOf('chr_') + 4, await load(project))!
      .items.map(({ entry }) => entry.name).sort();
  };
  deepStrictEqual(await names('fog-harbor'), ['港務長', '送信人'].sort());
  deepStrictEqual(await names('star-harbor'), ['領航員', '送信人'].sort());
  const fog = await load('fog-harbor');
  const id = 'chr_7km2x9qp4n8h';
  const expected = [event + `participants: [${id}]\n---\n`];
  deepStrictEqual(accept(fog, event + 'participants: [送信¦]\n---\n'), expected);
  deepStrictEqual(accept(fog, event + 'participants: [紅信¦使]\n---\n'), expected);
  deepStrictEqual(accept(fog, event + 'participants: 送信人¦\n---\n'), expected);
  deepStrictEqual(accept(fog, event + 'participants: [a, 送信¦, b] # 註\n---\n'),
    [event + `participants: [a, ${id}, b] # 註\n---\n`]);
  // The YAML is still incomplete here.
  deepStrictEqual(accept(fog, event + 'participants: [送信人¦\n'),
    [event + `participants: [${id}\n`]);
  deepStrictEqual(accept(fog, event.replaceAll('\n', '\r\n') + 'participants:\r\n  - 送信¦\r\n---'),
    [event.replaceAll('\n', '\r\n') + `participants:\r\n  - ${id}\r\n---`]);
  deepStrictEqual(accept(fog, '---\ntype: relationship\nfrom: 送信¦\n---\n'),
    [`---\ntype: relationship\nfrom: ${id}\n---\n`]);
});

test('suggests nothing outside reference fields and links', async () => {
  const fog = await load('fog-harbor');
  for (const text of [
    event + 'status: 送¦\n---\n',
    event + 'participants:¦\n---\n',
    event + 'parti¦\n---\n',
    '---\ntype: country\nparticipants: [送¦]\n---\n',
    event + '---\n\nparticipants: [送¦]\n',
    'participants: [送¦]\n',
  ]) {
    strictEqual(accept(fog, text), undefined, text);
  }
});

test('completes links in the text and keeps existing link text', async () => {
  const fog = await load('fog-harbor');
  // The relationship named after both characters is a candidate too, below the exact match.
  const linked = ['見[[chr_7km2x9qp4n8h|送信人]]。', '見[[rel_m4h8c7p2y9kd|送信人對港務長的信任]]。'];
  deepStrictEqual(accept(fog, '見[[送信人¦。'), linked);
  deepStrictEqual(accept(fog, '見[[送信人¦]]。'), linked);
  deepStrictEqual(accept(fog, '見[[紅信使¦|她]]。'), ['見[[chr_7km2x9qp4n8h|她]]。']);
  strictEqual(accept(fog, '見[[chr_7km2x9qp4n8h|她¦]]'), undefined);
});

test('writes links in tables so that they stay in their cell', async () => {
  const fog = await load('fog-harbor');
  const link = '[[chr_7km2x9qp4n8h\\|送信人]]';
  const first = (text: string) => accept(fog, text)?.[0];
  const table = '| 角色 | 地點 |\n|---|:-:|\n';
  for (const [before, after] of [
    [table + '| ', ' | 港口 |'], ['> | ', ' |'], [table.replaceAll('\n', '\r\n') + '| 港口 | ', ' |'],
    ['角色 | 地點\n--- | ---\n甲 | 乙\n', ' | 港口'],
  ] as const) {
    strictEqual(first(before + '[[送信人¦]]' + after), before + link + after);
  }
  // The text and the headings that are already there keep their own separator.
  strictEqual(first('| [[紅信使¦\\|她]] |'), '| [[chr_7km2x9qp4n8h\\|她]] |');
  const index = buildProjectIndex('root', fog.config, [parseEntryFile(
    { path: 'a.md', text: '---\nid: chr_a\ntype: character\n---\n## 外貌\n' }, fog.config)]);
  deepStrictEqual(accept(index, '| [[chr_a#外¦\\|她]] |'), ['| [[chr_a#外貌\\|她]] |']);
  // A paragraph after the table, or one that only contains the sign, is no table.
  for (const before of [table + '| 甲 | 乙 |\n\n', '甲 | 乙\n', '---\n']) {
    strictEqual(first(before + '見[[送信人¦]]'), before + '見' + link.replace('\\', ''));
  }
});

test('separates the heading of a link from its ID', async () => {
  const fog = await load('fog-harbor');
  const id = 'chr_7km2x9qp4n8h';
  const text = '見[[ ' + id + ' # C# 小調 |她]]。';
  for (const part of [id, '小調']) {
    const token = findIdAt(text, text.indexOf(part) + 1, fog)!;
    deepStrictEqual([token.id, token.section?.text, token.text], [id, 'C# 小調', '她']);
    strictEqual(text.slice(token.start, token.end), id);
    strictEqual(text.slice(token.section!.start, token.section!.end), 'C# 小調');
  }
  const linking = parseEntryFile(
    { path: 'a.md', text: '---\nid: fct_a\ntype: fact\n---\n[[' + id + '#外貌]]' }, fog.config);
  const index = buildProjectIndex('root', fog.config, [linking, parseEntryFile(
    { path: 'b.md', text: '---\nid: ' + id + '\ntype: character\n---\n' }, fog.config)]);
  deepStrictEqual(index.entries.map((entry) => findRelatedEntries(index, entry)
    .map((item) => [item.kind, item.entry.path])), [[['link', 'b.md']], [['backlink', 'a.md']]]);

  // Entries are suggested only before the #, and accepting one keeps the heading.
  deepStrictEqual(accept(fog, '見[[送信人#¦]]'), []);
  deepStrictEqual(accept(fog, '見[[紅信使¦#外貌]]。'), ['見[[' + id + '#外貌]]。']);
  const custom = buildProjectIndex('root', fog.config, ['"npc#1"', 'npc_2'].map((key) =>
    parseEntryFile({ path: key, text: '---\nid: ' + key + '\ntype: character\n---\n' }, fog.config)));
  deepStrictEqual(accept(custom, '[[npc¦]]'), ['[[npc_2]]']);
  deepStrictEqual(accept(custom, event + 'known_by: [npc¦]\n---\n'),
    ['npc#1', 'npc_2'].map((key) => event + 'known_by: [' + key + ']\n---\n'));
});

test('reads headings as written and completes them after the ID', async () => {
  const body = [
    '# 送信人', '## 外貌 ##', '## C# 小調', '## 用 @port@ 命名', '## 舊居 <!-- 待改 -->', '##',
    '## 草稿 [一]', '### 外貌', '## Old Harbor', '猜想', '## 猜想（未定案）',
  ].join('\r\n').replaceAll('@', '\x60');
  const headings = findHeadings(body);
  deepStrictEqual(headings.map(({ text }) => text), [
    '送信人', '外貌', 'C# 小調', '用 \x60port\x60 命名', '舊居', '草稿 [一]', '外貌', 'Old Harbor',
    '猜想（未定案）',
  ]);
  headings.forEach(({ text, start, end }) => strictEqual(body.slice(start, end), text));
  strictEqual(findSection(headings, ' 外貌 '), headings[1]);
  strictEqual(findSection(headings, 'old harbor'), headings[7]);
  strictEqual(findSection(headings, '外'), undefined);

  const fog = await load('fog-harbor');
  const index = buildProjectIndex('root', fog.config, [parseEntryFile(
    { path: 'a.md', text: '---\nid: chr_a\ntype: character\n---\n' + body }, fog.config)]);
  // A link cannot hold brackets, and equal headings are listed once.
  deepStrictEqual(suggestReferences('[[chr_a#', 8, index)!.items.map(({ heading }) => heading), [
    '送信人', '外貌', 'C# 小調', '用 \x60port\x60 命名', '舊居', 'Old Harbor', '猜想（未定案）']);
  deepStrictEqual(accept(index, '見[[chr_a#外¦。'), ['見[[chr_a#外貌]]。']);
  deepStrictEqual(accept(index, '見[[chr_a# 外¦觀]]。'), ['見[[chr_a#外貌]]。']);
  deepStrictEqual(accept(index, '見[[chr_a#c#¦|歌]]。'), ['見[[chr_a#C# 小調|歌]]。']);
  deepStrictEqual(accept(index, '見[[chr_b#¦]]。'), []);
});

test('finds the ID under the cursor and never picks one of several entries', async () => {
  const fog = await load('fog-harbor');
  const path = 'notes/content/characters/chr_7km2x9qp4n8h.md';
  const text = readFileSync(join('tests/fixtures/fog-harbor', path), 'utf8');
  const at = (part: string) => findIdAt(text, text.indexOf(part) + 2, fog);
  deepStrictEqual([at('cty_')?.id, at('cty_')?.target], ['cty_f3w8ma2k7d9p', 'country']);
  strictEqual(at('evt_')?.id, 'evt_n7d4k2q9w3xp');
  strictEqual(at('chr_')?.id, 'chr_7km2x9qp4n8h');
  strictEqual(at('燈塔熄滅'), undefined);
  strictEqual(at('紅信使'), undefined);
  deepStrictEqual(resolveId(fog, at('evt_')!).map((entry) => entry.name), ['燈塔熄滅']);
  deepStrictEqual(resolveId(await load('star-harbor'), at('evt_')!), []);

  const copies = ['a.md', 'b.md'].map((name) => parseEntryFile({ path: name, text }, fog.config));
  const twins = buildProjectIndex('root', fog.config, copies);
  deepStrictEqual(resolveId(twins, { id: 'chr_7km2x9qp4n8h' })
    .map((entry) => entry.path), ['a.md', 'b.md']);
  strictEqual(suggestReferences('[[送信人', 5, twins)?.items.length, 2);
  deepStrictEqual(twins.entries[0]!.links, [{ id: 'evt_n7d4k2q9w3xp', line: 15, column: 8 }]);
});

test('finds undeclared IDs anywhere in the front matter, whatever the line endings', async () => {
  const fog = await load('fog-harbor');
  const id = 'chr_7km2x9qp4n8h';
  const lines = [
    '---', 'id: evt_aaaaaaaaaaaa', 'type: event', 'shifts:', '  - start: "20:00"',
    `    keeper: ${id} # ${id}`, `    visitors: ["${id}", mara]`,
    '    handover: {witness: chr_0000000000zz, id: cty_f3w8ma2k7d9p}',
    `note: 見 ${id}`, `${id}: key`, 'topic: event_introduction', '---', '', id, '',
  ];
  for (const text of [lines.join('\n'), lines.join('\r\n'), '\uFEFF' + lines.join('\n')]) {
    const found = findFrontMatterIds(text);
    deepStrictEqual(found.map((token) => token.id),
      [id, id, 'chr_0000000000zz', 'cty_f3w8ma2k7d9p', 'event_introduction']);
    found.forEach((token) => strictEqual(text.slice(token.start, token.end), token.id));
    const resolve = (offset: number) => {
      const token = findIdAt(text, offset, fog);
      return token && resolveId(fog, token).map(({ name }) => name);
    };
    deepStrictEqual(resolve(text.indexOf(id) + 5), ['送信人']);
    deepStrictEqual(resolve(text.indexOf('"' + id) + 5), ['送信人']);
    // The form alone proves nothing, so an ID that no entry uses leads nowhere.
    deepStrictEqual(resolve(text.indexOf('chr_0000') + 5), []);
    deepStrictEqual(resolve(text.indexOf('event_intro') + 5), []);
    for (const part of ['# ' + id, '見 ' + id, id + ': key', 'mara']) {
      strictEqual(resolve(text.indexOf(part) + 4), undefined, part);
    }
    const { entry, diagnostics } = parseEntryFile({ path: 'a.md', text }, fog.config);
    deepStrictEqual([entry!.references.flatMap(({ values }) => values), diagnostics], [[], []]);
  }
  deepStrictEqual(findFrontMatterIds(`---\nkeeper: [${id}\n---\n`), []);
  deepStrictEqual(findFrontMatterIds(`keeper: ${id}\n`), []);
});

test('lists declared relations in both directions once, without names from the text', async () => {
  const fog = await load('fog-harbor');
  const describe = (id: string) => findRelatedEntries(fog, fog.entriesById.get(id)![0]!)
    .map(({ entry, kind, field }) => [kind, field, entry.id]);
  const actor = describe('chr_7km2x9qp4n8h');
  deepStrictEqual(actor.slice(0, 2), [
    ['reference', 'countries', 'cty_f3w8ma2k7d9p'],
    ['link', undefined, 'evt_n7d4k2q9w3xp'],
  ]);
  strictEqual(actor.some(([kind, field, id]) =>
    kind === 'backlink' && field === 'participants' && id === 'evt_n7d4k2q9w3xp'), true);
  strictEqual(new Set(actor.map(String)).size, actor.length);
  strictEqual(actor.some(([, , id]) => id === 'chr_7km2x9qp4n8h'), false);
});
