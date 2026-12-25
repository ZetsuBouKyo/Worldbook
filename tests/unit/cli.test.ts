import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { run } from '../../src/cli';
import { initializeProject } from '../../src/editor/project-files';

async function folder(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worldbook-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function call(...args: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await run(args, (line) => output.push(line), (line) => errors.push(line));
  return { code, output, errors };
}

test('creates one registered draft per name and reports it as JSON', async (t) => {
  const root = await folder(t);
  await initializeProject(root, resolve('templates'));
  const { code, output, errors } = await call('create', root, 'character', '送信人', '港務長');
  strictEqual(code, 0);
  deepStrictEqual(errors, []);
  const entries = output.map((line) => JSON.parse(line) as { id: string; name: string; path: string });
  deepStrictEqual(entries.map(({ name }) => name), ['送信人', '港務長']);
  const used = await readdir(join(root, '.worldbook/used-ids'));
  for (const { id, name, path } of entries) {
    match(id, /^chr_[a-z0-9]{12}$/);
    strictEqual(path.endsWith('/' + id + '.md') && !path.includes('\\'), true);
    strictEqual(used.includes(id), true);
    const text = await readFile(join(root, path), 'utf8');
    strictEqual(text.includes('id: ' + id) && text.includes('# ' + name), true);
  }
  const unnamed = await call('create', root, 'character');
  strictEqual(unnamed.code, 0);
  strictEqual(unnamed.output.length, 1);
});

test('refuses wrong arguments, unknown types and other folders without writing', async (t) => {
  const root = await folder(t);
  strictEqual((await call()).code, 2);
  strictEqual((await call('create', root)).code, 2);
  strictEqual((await call('create', root, 'character', '送信人')).code, 1);
  deepStrictEqual(await readdir(root), []);
  await initializeProject(root, resolve('templates'));
  const wrong = await call('create', root, 'spaceship', '送信人');
  strictEqual(wrong.code, 1);
  match(wrong.errors[0]!, /Unknown type: spaceship\. Available: .*character/);
});
