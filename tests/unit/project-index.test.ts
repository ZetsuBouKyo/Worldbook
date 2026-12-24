import { deepStrictEqual, notStrictEqual, rejects, strictEqual } from 'node:assert';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex } from '../../src/core/project-index';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const sharedId = 'chr_7km2x9qp4n8h';
const actorPath = 'notes/content/characters/' + sharedId + '.md';

async function copies(t: TestContext, ...names: string[]): Promise<string[]> {
  const base = await mkdtemp(join(tmpdir(), 'worldbook-index-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return Promise.all(names.map(async (name, index) => {
    const root = join(base, String(index));
    await cp(join('tests/fixtures', name), root, { recursive: true });
    return root;
  }));
}

test('keeps the shared P1 ID separate in either root order', async (t) => {
  const [fog, star] = await copies(t, 'fog-harbor', 'star-harbor') as [string, string];
  const expected = new Map([
    [fog, { projectId: 'fog-harbor', alias: '紅信使', country: 'cty_f3w8ma2k7d9p' }],
    [star, { projectId: 'star-harbor', alias: '軌道信差', country: 'cty_r5mx2k9p7q4v' }],
  ]);
  for (const order of [[fog, star], [star, fog]]) {
    const indexes = new ProjectIndexes();
    const built = await Promise.all(order.map((root) => indexes.get(root)));
    for (const [position, root] of order.entries()) {
      const index = built[position]!;
      const { projectId, alias, country } = expected.get(root)!;
      strictEqual(index.root, root);
      strictEqual(index.projectId, projectId);
      strictEqual(index.entries.length, 6);
      deepStrictEqual(index.problems, []);
      const matches = index.entriesById.get(sharedId)!;
      deepStrictEqual(matches.map((entry) => [entry.path, entry.aliases]), [[actorPath, [alias]]]);
      strictEqual(matches[0]!.references[0]!.values[0]!.id, country);
      // Every configured reference resolves in its own root to the declared type.
      for (const { target, values } of index.entries.flatMap((entry) => entry.references)) {
        for (const { id } of values) {
          deepStrictEqual(index.entriesById.get(id)?.map((entry) => entry.type), [target]);
        }
      }
    }
  }
});

test('copies with the same project ID stay separate and rebuild independently', async (t) => {
  const [left, right] = await copies(t, 'fog-harbor', 'fog-harbor') as [string, string];
  const indexes = new ProjectIndexes();
  const before = await indexes.get(right);
  await indexes.get(left);
  const file = join(left, actorPath);
  await writeFile(file, (await readFile(file, 'utf8')).replace('紅信使', '藍信使'));
  const changed = await indexes.rebuild(left);
  deepStrictEqual(changed?.entriesById.get(sharedId)?.[0]?.aliases, ['藍信使']);
  strictEqual(await indexes.get(left), changed);
  strictEqual(await indexes.get(right), before);
  deepStrictEqual(before?.entriesById.get(sharedId)?.[0]?.aliases, ['紅信使']);
});

test('rebuilding after the cache is cleared gives the same result', async (t) => {
  const roots = await copies(t, 'fog-harbor', 'star-harbor');
  await writeFile(join(roots[0]!, 'notes/lore/facts/damaged.md'), '---\nid: [\n---\n');
  const indexes = new ProjectIndexes();
  for (const root of roots) {
    const first = await indexes.get(root);
    strictEqual(await indexes.get(root), first);
    indexes.clear();
    const second = await indexes.get(root);
    notStrictEqual(second, first);
    deepStrictEqual(second, first);
  }
});

test('keeps duplicates and problem files regardless of the listing order', () => {
  const config = parseProjectConfig(`schema_version: 1
project_id: orbit-test
language: en
name_field: title
types:
  star: {label: Star, prefix: str, directory: stars}
`);
  const sources = [
    { path: 'stars/b.md', text: '---\nid: str_a\ntype: star\n---\n' },
    { path: 'stars/locked.md' },
    { path: 'stars/a.md', text: '---\nid: str_a\ntype: star\nstatus: final\n---\n' },
    { path: 'stars/bad.md', text: 'no front matter' },
  ];
  const index = buildProjectIndex('root', config, sources);
  deepStrictEqual(index.entriesById.get('str_a')?.map((entry) => entry.path),
    ['stars/a.md', 'stars/b.md']);
  deepStrictEqual(index.problems.map(({ path, diagnostics }) => [path, diagnostics[0]?.code]), [
    ['stars/a.md', 'field-invalid'],
    ['stars/bad.md', 'front-matter-missing'],
    ['stars/locked.md', 'file-unreadable'],
  ]);
  deepStrictEqual(buildProjectIndex('root', config, [...sources].reverse()), index);
});

test('scans only configured content and does not follow links', async (t) => {
  const [root, outside] = await copies(t, 'fog-harbor', 'star-harbor') as [string, string];
  const config = join(root, '.worldbook/config.yaml');
  const source = await readFile(config, 'utf8');
  await writeFile(config, source.replace('notes/ideas]', 'notes/lore/facts/old]'));
  const text = '---\nid: fct_extra\ntype: fact\n---\n';
  for (const path of ['notes', 'notes/lore/facts/old', 'notes/lore/facts/new']) {
    await mkdir(join(root, path), { recursive: true });
    await writeFile(join(root, path, 'extra.md'), text);
  }
  await symlink(join(outside, 'notes'), join(root, 'notes/lore/facts/linked'), 'junction');
  const index = await new ProjectIndexes().get(root);
  strictEqual(index?.entries.length, 7);
  deepStrictEqual(index.entriesById.get('fct_extra')?.map((entry) => entry.path),
    ['notes/lore/facts/new/extra.md']);
});

test('does not cache missing or invalid projects', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const config = join(root, '.worldbook/config.yaml');
  const source = await readFile(config, 'utf8');
  const indexes = new ProjectIndexes();
  await rm(config);
  strictEqual(await indexes.get(root), undefined);
  await writeFile(config, 'types: [');
  await rejects(indexes.get(root), ConfigError);
  await writeFile(config, source);
  strictEqual((await indexes.get(root))?.entries.length, 6);
});
