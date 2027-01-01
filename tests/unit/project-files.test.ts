import { deepStrictEqual, notStrictEqual, rejects, strictEqual } from 'node:assert';
import {
  mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { initializeProject, ProjectPathError, readProject } from '../../src/editor/project-files';

const bundled = resolve('templates');

async function temp(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worldbook-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('creates independent projects with all bundled templates and content directories', async (t) => {
  const first = await temp(t);
  const second = await temp(t);
  strictEqual(await readProject(first), undefined);
  deepStrictEqual(await readdir(first), []);
  const { config, created } = await initializeProject(first, bundled);
  strictEqual(created, 10);
  strictEqual(config.types.length, 8);
  strictEqual(config.ignoresPlainFiles, true);
  for (const type of config.types) {
    strictEqual((await stat(join(first, type.directory))).isDirectory(), true);
    const name = type.template!;
    const copy = join(first, '.worldbook/templates', name);
    deepStrictEqual(await readFile(copy), await readFile(join(bundled, name)));
  }
  const other = await initializeProject(second, bundled);
  notStrictEqual(config.projectId, other.config.projectId);
});

test('reruns preserve edited files and restore only missing templates', async (t) => {
  const root = await temp(t);
  await initializeProject(root, bundled);
  const dir = join(root, '.worldbook/templates');
  const file = join(dir, 'character.md');
  const config = join(root, '.worldbook/config.yaml');
  const edited = (await readFile(config, 'utf8')) + '\n# 保留註解\r\ncustom: true\r\n';
  await writeFile(file, '# 角色筆記\r\n');
  await writeFile(config, edited);
  await rm(join(dir, 'fact.md'));
  strictEqual((await initializeProject(root, bundled)).created, 1);
  strictEqual((await initializeProject(root, bundled)).created, 0);
  strictEqual(await readFile(file, 'utf8'), '# 角色筆記\r\n');
  strictEqual(await readFile(config, 'utf8'), edited);
});

test('invalid project configuration is left untouched', async (t) => {
  const root = await temp(t);
  const dir = join(root, '.worldbook');
  await mkdir(dir);
  const file = join(dir, 'config.yaml');
  await writeFile(file, 'types: [');
  await rejects(initializeProject(root, bundled), ConfigError);
  strictEqual(await readFile(file, 'utf8'), 'types: [');
  deepStrictEqual(await readdir(dir), ['config.yaml']);
  deepStrictEqual(await readdir(root), ['.worldbook']);
});

test('a linked template directory cannot redirect writes outside the project', async (t) => {
  const outside = await temp(t);
  const root = await temp(t);
  await mkdir(join(root, '.worldbook'));
  await symlink(outside, join(root, '.worldbook/templates'), 'junction');
  await rejects(initializeProject(root, bundled), ProjectPathError);
  deepStrictEqual(await readdir(outside), []);
});

test('a project from before `ignore_plain_files` keeps its configuration', async (t) => {
  const root = await temp(t);
  const file = join(root, '.worldbook/config.yaml');
  const older = (await readFile(join(bundled, 'config.yaml'), 'utf8'))
    .replace(/^ignore_plain_files: .*\r?\n/m, '');
  strictEqual(parseProjectConfig(older).ignoresPlainFiles, false);
  await mkdir(join(root, '.worldbook'));
  await writeFile(file, older);
  strictEqual((await initializeProject(root, bundled)).config.ignoresPlainFiles, false);
  strictEqual(await readFile(file, 'utf8'), older);
});
