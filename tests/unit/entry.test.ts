import { deepStrictEqual, match, rejects, strictEqual, throws } from 'node:assert';
import { mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parse } from 'yaml';
import {
  allocateEntryId, IdAllocationError, readExistingId, readTemplate, renderEntry,
} from '../../src/core/entry';
import { getEntryExcerpt } from '../../src/core/entry-name';
import { searchEntries } from '../../src/core/entry-search';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { createEntry, TemplateFieldsError, TemplateMissingError } from '../../src/editor/entry-files';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { initializeProject, ProjectPathError, readProject } from '../../src/editor/project-files';

const first = '111111111111';
const second = '222222222222';

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'worldbook-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { config } = await initializeProject(root, resolve('templates'));
  return { root, config };
}

test('uses a configured name field and writes a plain Markdown template without execution', () => {
  const type = {
    key: 'planet', prefix: 'pln', label: '星球', directory: 'planets', references: [], images: [], kinds: [], attitudes: [], sharedValues: [], fields: [], isSearched: true, isInContext: true,
  };
  const id = 'pln_' + first;
  const body = '## 氣候\n\n{{literal}}\n';
  const name = '港口: #1';
  const text = renderEntry(id, type, 'title', name, body);
  deepStrictEqual(parse(text.split('---')[1]!), {
    id, type: 'planet', status: 'draft', title: name, name_status: 'temporary',
  });
  strictEqual(text.endsWith('# ' + name + '\n\n' + body), true);
  strictEqual(renderEntry(id, type, 'title', '', ''),
    '---\nid: ' + id + '\ntype: planet\nstatus: draft\ntitle: ""\nname_status: unnamed\n---\n\n# ' + id + '\n\n');
});

test('a template decides the fields, their order and the status', async (t) => {
  const { root, config } = await project(t);
  const path = join(root, '.worldbook/templates/character.md');
  const create = async (template: string, name = '送信人') => {
    await writeFile(path, template);
    return readFile((await createEntry(root, config, 'character', name)).path, 'utf8');
  };
  const template = [
    '---', '# 建檔後再補', 'status: idea # 想好再改', 'version: 1.0.0', 'id:', 'type:', 'name_zh_tw:',
    'countries: []', 'scenes: [{events: [a, b]}]', 'note: "' + '很長的說明 '.repeat(30) + '"', '---', '',
    '## 外觀', '',
  ];
  for (const newline of ['\n', '\r\n']) {
    const text = await create(template.join(newline));
    const id = readExistingId(text)!;
    // Only the name status was left out. It goes first, and the comment stays with its field.
    strictEqual(text, template.join('\n')
      .replace('---\n', '---\nname_status: temporary\n')
      .replace('id:', 'id: ' + id).replace('type:', 'type: character')
      .replace('name_zh_tw:', 'name_zh_tw: 送信人').replace('\n## 外觀', '\n# 送信人\n\n## 外觀'));
  }
  // The tool knows these values better than a template can.
  const fixed = await create('---\nid: chr_x\ntype: event\nname_zh_tw: 甲\nname_status: confirmed\n---\n', '');
  const fields = parse(fixed.split('---')[1]!);
  deepStrictEqual([fields.type, fields.status, fields.name_zh_tw, fields.name_status],
    ['character', 'draft', '', 'unnamed']);
  match(fields.id, /^chr_[a-z0-9]{12}$/);
  match(await create('---\nstatus:\n---\n'), /^status: draft$/m);
  match(await create('---\n---\n## 外觀\n'), /^status: draft$[\s\S]*## 外觀/m);
});

test('a template with broken fields creates nothing and uses no ID', async (t) => {
  const { root, config } = await project(t);
  for (const fields of ['a: [', '- a', 'a: 1\na: 2']) {
    strictEqual(readTemplate('---\n' + fields + '\n---\n'), undefined);
    await writeFile(join(root, '.worldbook/templates/character.md'), '---\n' + fields + '\n---\n');
    await rejects(createEntry(root, config, 'character', ''), TemplateFieldsError);
  }
  strictEqual((await readdir(join(root, '.worldbook'))).includes('used-ids'), false);
});

test('IDs survive title edits, manual moves, deprecation and removal across reloads', async (t) => {
  const { root, config } = await project(t);
  const entry = await createEntry(root, config, 'character', '送信人', () => first);
  const source = await readFile(entry.path, 'utf8');
  match(source, /## 人物印象/);
  strictEqual(entry.id, 'chr_' + first);
  await writeFile(entry.path, source.replaceAll('送信人', '信使'));
  const moved = join(root, 'notes/lore/events', entry.id + '.md');
  await rename(entry.path, moved);
  const changed = await readFile(moved, 'utf8');
  strictEqual(readExistingId(changed), entry.id);
  await writeFile(moved, changed.replace('status: draft', 'status: deprecated'));
  await rejects(createEntry(root, config, 'character', '信使', () => first), IdAllocationError);
  await rm(moved);
  const reloaded = await readProject(root);
  const codes = [first, second];
  const next = await createEntry(root, reloaded!, 'character', '信使', () => codes.shift()!);
  strictEqual(next.id, 'chr_' + second);
});

test('remembers imported IDs from front matter even with a different filename and type', async (t) => {
  const { root, config } = await project(t);
  const file = join(root, 'notes/lore/facts/legacy.md');
  const original = '---\r\nid: chr_' + first + '\r\nstatus: deprecated\r\n---\r\n';
  await writeFile(file, original);
  const codes = [first, second];
  const next = await createEntry(root, config, 'character', '新人物', () => codes.shift()!);
  strictEqual(next.id, 'chr_' + second);
  strictEqual(await readFile(file, 'utf8'), original);
  await rm(file);
  await rejects(createEntry(root, config, 'character', '', () => first), IdAllocationError);
});

test('a filename collision never overwrites a file without YAML', async (t) => {
  const { root, config } = await project(t);
  const file = join(root, 'notes/content/characters/chr_' + first + '.md');
  await writeFile(file, 'keep this file');
  const codes = [first, second];
  const next = await createEntry(root, config, 'character', '', () => codes.shift()!);
  strictEqual(next.id, 'chr_' + second);
  strictEqual(await readFile(file, 'utf8'), 'keep this file');
});

test('identical IDs in independent projects do not conflict', async (t) => {
  const left = await project(t);
  const right = await project(t);
  const fog = await createEntry(left.root, left.config, 'country', '霧港', () => first);
  const star = await createEntry(right.root, right.config, 'country', '星港', () => first);
  strictEqual(fog.id, star.id);
  match(await readFile(fog.path, 'utf8'), /# 霧港/);
  match(await readFile(star.path, 'utf8'), /# 星港/);
});

test('concurrent requests with the same code create separate drafts', async (t) => {
  const { root, config } = await project(t);
  const entries = await Promise.all(['甲', '乙'].map((name) => {
    const codes = [first, second];
    return createEntry(root, config, 'country', name, () => codes.shift()!);
  }));
  deepStrictEqual(entries.map((entry) => entry.id).sort(), ['cty_' + first, 'cty_' + second]);
  for (const [index, entry] of entries.entries()) {
    const text = await readFile(entry.path, 'utf8');
    strictEqual(text.includes('# ' + ['甲', '乙'][index]), true);
  }
});

test('configuration cannot redirect IDs or replace reserved metadata fields', async (t) => {
  const { root } = await project(t);
  const source = await readFile(join(root, '.worldbook/config.yaml'), 'utf8');
  throws(() => parseProjectConfig(source.replace('prefix: chr', 'prefix: ../bad')), ConfigError);
  throws(() => parseProjectConfig(source.replace('name_field: name_zh_tw', 'name_field: id')),
    ConfigError);
  await rejects(allocateEntryId('chr', async () => true, () => '../bad'), IdAllocationError);
});

test('does not follow a linked ID registry or consume a missing template', async (t) => {
  const { root, config } = await project(t);
  const outside = (await project(t)).root;
  const before = await readdir(outside);
  await symlink(outside, join(root, '.worldbook/used-ids'), 'junction');
  await rejects(createEntry(root, config, 'country', '甲'), ProjectPathError);
  deepStrictEqual(await readdir(outside), before);
  await rm(join(root, '.worldbook/templates/country.md'));
  await rejects(createEntry(root, config, 'country', '乙'), TemplateMissingError);
});

test('an idea without a name is saved, found after reopening and keeps its ID', async (t) => {
  const { root, config } = await project(t);
  const idea = '每次我去寄信，窗口那個人總會先把牆上的鐘撥慢五分鐘';
  const entry = await createEntry(root, config, 'character', '', undefined, idea);
  const source = await readFile(entry.path, 'utf8');
  match(source, /name_status: unnamed/);
  strictEqual(source.indexOf(idea) < source.indexOf('## 人物印象'), true);

  // A new instance has no cache, as after reopening the project.
  const reopened = (await new ProjectIndexes().get(root))!;
  deepStrictEqual(reopened.problems, []);
  const [found, ...others] = searchEntries(reopened, '撥慢五分鐘');
  deepStrictEqual([found?.entry.id, found?.field, others.length], [entry.id, 'text', 0]);
  strictEqual(getEntryExcerpt(found!.entry.body), idea);

  await writeFile(entry.path, source.replace('name_zh_tw: ""', 'name_zh_tw: 撥慢鐘的職員'));
  const named = (await new ProjectIndexes().get(root))!;
  deepStrictEqual(searchEntries(named, '撥慢鐘').map((item) => [item.entry.id, item.field]),
    [[entry.id, 'name']]);
  strictEqual(entry.path.endsWith(entry.id + '.md'), true);
});

test('excerpts skip headings and markers and shorten long text', () => {
  strictEqual(getEntryExcerpt('\r\n# 標題\r\n\r\n> - 引文\r\n'), '引文');
  strictEqual(getEntryExcerpt('# 標題\n\n## 小節\n'), undefined);
  strictEqual(getEntryExcerpt('字'.repeat(50)), '字'.repeat(40) + '…');
});
