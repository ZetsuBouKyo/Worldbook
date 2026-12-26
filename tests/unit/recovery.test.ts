import { deepStrictEqual, rejects, strictEqual } from 'node:assert';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConfigError } from '../../src/core/project-config';
import { createEntry } from '../../src/editor/entry-files';
import { initializeProject, readProject } from '../../src/editor/project-files';
import { ProjectIndexes } from '../../src/editor/project-indexes';

function copyExample(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync('examples/clock-tower', root, { recursive: true });
  return root;
}

/** Every file of the project with its content. */
function readAll(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => join(item.parentPath, item.name))
    .sort().map((path) => [path, readFileSync(path, 'base64')]));
}

test('a damaged configuration changes no file, and restoring it brings everything back', async (t) => {
  const root = copyExample(t);
  const path = join(root, '.worldbook/config.yaml');
  const source = readFileSync(path, 'utf8');
  const original = readAll(root);
  const { entries } = (await new ProjectIndexes().get(root))!;
  const config = (await readProject(root))!;
  const damaged = [
    '', '\0'.repeat(source.length), 'types: [', '<<<<<<< HEAD\n' + source,
    source.replace('schema_version: 1', 'schema_version: 2'),
  ];
  for (const text of damaged) {
    writeFileSync(path, text);
    const before = readAll(root);
    await rejects(new ProjectIndexes().get(root), ConfigError);
    // Initializing again must not replace the file that the author still has to repair.
    await rejects(initializeProject(root, resolve('templates')), ConfigError);
    deepStrictEqual(readAll(root), before);
    writeFileSync(path, source);
    deepStrictEqual(readAll(root), original);
    deepStrictEqual((await new ProjectIndexes().get(root))!.entries, entries);
  }
  // Without the file, initializing adds a new one and leaves the entries alone.
  rmSync(path);
  await initializeProject(root, resolve('templates'));
  strictEqual((await readProject(root))!.projectId === config.projectId, false);
  writeFileSync(path, source);
  const restored = readAll(root);
  for (const [file, content] of Object.entries(original)) {
    strictEqual(restored[file], content, file);
  }
});

test('lost IDs are recorded again, except those without a file in a content folder', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { config } = await initializeProject(root, resolve('templates'));
  const create = (name: string) => createEntry(root, config, 'character', name);
  const [kept, broken, archived, deleted] =
    [await create('送信人'), await create('守夜人'), await create('鐘匠'), await create('船員')];
  writeFileSync(broken.path, readFileSync(broken.path, 'utf8').replace('type: character', 'type: ['));
  const archive = join(root, 'notes/archive');
  mkdirSync(archive, { recursive: true });
  renameSync(archived.path, join(archive, basename(archived.path)));
  rmSync(deleted.path);
  const registry = join(root, '.worldbook/used-ids');
  rmSync(registry, { recursive: true });

  const before = readAll(root);
  const next = await create('新角色');
  deepStrictEqual(readdirSync(registry).sort(), [kept.id, broken.id, next.id].sort());
  const after = readAll(root);
  for (const [file, content] of Object.entries(before)) {
    strictEqual(after[file], content, file);
  }
});
