import { deepStrictEqual, match, rejects, strictEqual, throws } from 'node:assert';
import { mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parse } from 'yaml';
import { allocateEntryId, IdAllocationError, readExistingId, renderEntry } from '../../src/core/entry';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { createEntry } from '../../src/editor/entry-files';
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
    key: 'planet', prefix: 'pln', label: '星球', directory: 'planets', references: [],
  };
  const id = 'pln_' + first;
  const body = '## 氣候\n\n{{literal}}\n';
  const name = '港口: #1';
  const text = renderEntry(id, type, 'title', name, body);
  deepStrictEqual(parse(text.split('---')[1]!), {
    id, type: 'planet', status: 'draft', title: name, name_status: 'temporary',
  });
  strictEqual(text.endsWith('# ' + name + '\n\n' + body), true);
  match(renderEntry(id, type, 'title', '', ''), /name_status: unnamed/);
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
  await rejects(createEntry(root, config, 'country', '乙'), ConfigError);
});
