import { deepStrictEqual, notStrictEqual, rejects, strictEqual } from 'node:assert';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const sharedId = 'chr_7km2x9qp4n8h';
const actorPath = 'notes/content/characters/' + sharedId + '.md';

function problems(index: ProjectIndex | undefined) {
  return index?.problems.map(({ path, diagnostics }) =>
    [path, ...diagnostics.map(({ code, line, column }) => [code, line, column].join(':'))]);
}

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
  const files = sources.map((source) => parseEntryFile(source, config));
  const index = buildProjectIndex('root', config, files);
  deepStrictEqual(index.entriesById.get('str_a')?.map((entry) => entry.path),
    ['stars/a.md', 'stars/b.md']);
  deepStrictEqual(problems(index), [
    ['stars/a.md', 'field-invalid:4:9', 'duplicate-id:2:5'],
    ['stars/b.md', 'duplicate-id:2:5'],
    ['stars/bad.md', 'front-matter-missing:1:1'],
    ['stars/locked.md', 'file-unreadable:1:1'],
  ]);
  deepStrictEqual(index.problems[1]!.diagnostics[0]!.related,
    [{ path: 'stars/a.md', line: 2, column: 5 }]);
  deepStrictEqual(buildProjectIndex('root', config, files.reverse()), index);
});

test('reports equal values only within the types of a rule', () => {
  const config = parseProjectConfig(`schema_version: 1
project_id: orbit-test
language: en
name_field: title
unique_fields:
  - {field: code, types: [star, moon]}
  - {field: code, types: [star]}
  - {field: code, types: [ship]}
types:
  star: {label: Star, prefix: str, directory: stars}
  moon: {label: Moon, prefix: mon, directory: moons}
  ship: {label: Ship, prefix: shp, directory: ships}
  crew: {label: Crew, prefix: crw, directory: crews}
`);
  const build = (files: Record<string, string>) => buildProjectIndex('root', config,
    Object.entries(files).map(([path, fields]) => {
      const [type, id] = path.split('/') as [string, string];
      return parseEntryFile({ path, text: `---\nid: ${id.split('.')[0]}\ntype: ${type}\n${fields}\n---\n` }, config);
    }));
  const index = build({
    'star/s1': 'title: Vega\ncode: vega', 'star/s2': 'title: Copy\ncode: " Vega "',
    'moon/m1': 'code: VEGA',
    // Other types, and types without a rule, may use the value again.
    'ship/h1': 'code: vega', 'crew/c1': 'code: vega', 'crew/c2': 'code: vega',
    // Empty values and lists are not compared, numbers are.
    'star/e1': 'code:', 'star/e2': 'code: ""', 'star/e3': 'title: None',
    'star/l1': 'code: [a]', 'star/l2': 'code: [a]',
    'ship/n1': 'code: 7', 'ship/n2': 'code: "7"',
  });
  deepStrictEqual(problems(index), [
    ['moon/m1', 'field-repeated:4:7'],
    ['ship/n1', 'field-repeated:4:7'], ['ship/n2', 'field-repeated:4:7'],
    ['star/s1', 'field-repeated:5:7'], ['star/s2', 'field-repeated:5:7'],
  ]);
  deepStrictEqual(index.problems.find(({ path }) => path === 'star/s1')!.diagnostics, [{
    code: 'field-repeated', field: 'code', value: 'vega', line: 5, column: 7, names: ['m1', 'Copy'],
    related: [{ path: 'moon/m1', line: 4, column: 7 }, { path: 'star/s2', line: 5, column: 7 }],
  }]);
  // A copied file only reports its ID, because the fields are equal for the same reason.
  deepStrictEqual(problems(build({ 'star/s1.a': 'code: x', 'star/s1.b': 'code: x' })),
    [['star/s1.a', 'duplicate-id:2:5'], ['star/s1.b', 'duplicate-id:2:5']]);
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

test('updates duplicates and references as files change, matching a full rebuild', async (t) => {
  const [root, other] = await copies(t, 'fog-harbor', 'star-harbor') as [string, string];
  const indexes = new ProjectIndexes();
  const separate = await indexes.get(other);
  await indexes.get(root);
  async function expectAfter(paths: string[], expected: unknown): Promise<void> {
    const updated = await indexes.update(root, paths);
    deepStrictEqual(problems(updated), expected);
    deepStrictEqual(updated, await new ProjectIndexes().get(root));
  }
  const event = 'notes/lore/events/evt_n7d4k2q9w3xp.md';
  const relation = 'notes/lore/relationships/rel_m4h8c7p2y9kd.md';
  const text = await readFile(join(root, actorPath), 'utf8');

  const copy = 'notes/content/characters/copy.md';
  await writeFile(join(root, copy), text);
  await expectAfter([copy], [[actorPath, 'duplicate-id:2:5'], [copy, 'duplicate-id:2:5']]);
  const moved = 'notes/lore/facts/copy.md';
  await rename(join(root, copy), join(root, moved));
  await expectAfter([copy, moved], [[actorPath, 'duplicate-id:2:5'], [moved, 'duplicate-id:2:5']]);
  // Removing the original leaves the moved copy as the only holder, so references still work.
  await rm(join(root, actorPath));
  await expectAfter([actorPath], []);
  await rm(join(root, moved));
  const missing = await indexes.update(root, [moved]);
  deepStrictEqual(missing?.problems.map(({ path }) => path), [event, relation]);
  deepStrictEqual(missing.problems[1]!.diagnostics, [{
    code: 'reference-missing', field: 'from', id: sharedId, target: 'character', line: 6, column: 7,
  }]);

  // A damaged target reports itself once, without breaking everything that refers to it.
  await writeFile(join(root, actorPath), text.replace('[紅信使]', '[紅信使'));
  const damaged = await indexes.update(root, [actorPath]);
  deepStrictEqual(damaged?.problems.map(({ path }) => path), [actorPath]);
  strictEqual(damaged.problems[0]!.diagnostics[0]!.code, 'yaml-syntax');
  await writeFile(join(root, actorPath), text.replace('type: character', 'type: country'));
  const mismatch = await indexes.update(root, [actorPath]);
  deepStrictEqual(problems(mismatch)?.at(-1), [relation, 'reference-type-mismatch:6:7']);
  await writeFile(join(root, actorPath), text);
  await expectAfter([actorPath], []);
  strictEqual(await indexes.get(other), separate);
});

test('grades broken links by whether the ID was generated', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const indexes = new ProjectIndexes();
  await indexes.get(root);
  const path = 'notes/lore/facts/links.md';
  const id = 'chr_a1b2c3d4e5f6';
  const target = 'notes/content/characters/' + id + '.md';
  const write = (body: string) => writeFile(join(root, path),
    '---\nid: fct_links\ntype: fact\n---\n' + body);
  const update = async (...paths: string[]) => problems(await indexes.update(root, paths));

  await write('見 [[' + id + '|她]]、[[ 送信人 ]]、[[old_mayor]] 與 [[' + sharedId + ']]。\r\n');
  const unresolved = ['link-unresolved:5:29', 'link-unresolved:5:38'];
  deepStrictEqual(await update(path), [[path, 'link-missing:5:5', ...unresolved]]);
  const text = '---\nid: ' + id + '\ntype: character\n---\n';
  await writeFile(join(root, target), text);
  deepStrictEqual(await update(target), [[path, ...unresolved]]);
  // A damaged target only reports itself.
  await writeFile(join(root, target), text.replace('type: ', 'type: ['));
  deepStrictEqual(await update(target), [[target, 'yaml-syntax:4:1'], [path, ...unresolved]]);
  await rm(join(root, target));
  deepStrictEqual(await update(target), [[path, 'link-missing:5:5', ...unresolved]]);

  // Code and comments are skipped, but text after them is still checked.
  for (const newline of ['\n', '\r\n']) {
    await write([
      '@[[a]]@ @@[[b]] @ [[c]]@@ <!-- [[d]]', '[[e]] --> [[seen_1]]',
      '@@@md', '[[f]] <!--', '@@@', '[[seen_2]] 單一 @ 符號', '', '[[seen_3]] @',
      '> ~~~', '> [[g]]', '> ~~~', '[[seen_4]]', '<!-- [[h]]',
    ].join(newline).replaceAll('@', '\x60'));
    deepStrictEqual(await update(path), [[path, 'link-unresolved:6:13', 'link-unresolved:10:3',
      'link-unresolved:12:3', 'link-unresolved:16:3']]);
  }
});

test('reads the ID of links to sections and reports IDs that links cannot hold', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const indexes = new ProjectIndexes();
  await indexes.get(root);
  const path = 'notes/lore/facts/links.md';
  const write = (fields: string, body: string) => writeFile(join(root, path),
    '---\n' + fields + '\ntype: fact\n---\n' + body);
  const update = async () => problems(await indexes.update(root, [path]));

  // The part before the first # decides whether the entry exists, and how a loss is graded.
  await write('id: fct_links', [
    '`[[' + sharedId + '#外貌]]` [[' + sharedId + '#]]',
    '[[chr_a1b2c3d4e5f6#外貌]] [[送信人#外貌]] [[#外貌]]',
  ].join('\n'));
  deepStrictEqual(await update(),
    [[path, 'link-missing:6:3', 'link-unresolved:6:27', 'link-unresolved:6:38']]);

  // Such an ID stays valid in reference fields.
  for (const id of ['npc#1', 'npc|1', 'npc[1]']) {
    await write('id: "' + id + '"\nknown_by: ["' + id + '"]', '');
    deepStrictEqual(await update(), [[path, 'id-not-linkable:2:5']], id);
  }
});

test('reports links to headings that the entry does not have', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const indexes = new ProjectIndexes();
  await indexes.get(root);
  const path = 'notes/lore/facts/links.md';
  const target = 'notes/lore/facts/target.md';
  const write = (file: string, id: string, body: string) => writeFile(join(root, file),
    '---\nid: ' + id + '\ntype: fact\n---\n' + body);
  const update = async (...paths: string[]) => problems(await indexes.update(root, paths));

  await write(path, 'fct_links', '[[fct_target#外貌]] [[fct_target# old NAME |她]]');
  const second = 'section-missing:5:33';
  for (const newline of ['\n', '\r\n']) {
    await write(target, 'fct_target', ['# 目標', '## 外貌', '### Old name ##'].join(newline));
    deepStrictEqual(await update(path, target), []);
    // Renaming a heading breaks the link until the name returns.
    await write(target, 'fct_target', ['# 目標', '## 外觀', '### Old name'].join(newline));
    deepStrictEqual(await update(target), [[path, 'section-missing:5:14']]);
    // Text that only looks like a heading does not count.
    await write(target, 'fct_target', [
      '~~~', '## 外貌', '~~~', '<!--', '## 外貌', '-->', '#外貌', '    ## 外貌', '## Old name',
    ].join(newline));
    deepStrictEqual(await update(target), [[path, 'section-missing:5:14']]);
  }
  await write(target, 'fct_target', '');
  deepStrictEqual(await update(target), [[path, 'section-missing:5:14', second]]);
  // A damaged entry only reports itself, and a lost one is reported once for each link.
  await writeFile(join(root, target).replace('target.md', 'fct_target.md'), '---\nid: [\n---\n');
  await rm(join(root, target));
  const damaged = await update(target, 'notes/lore/facts/fct_target.md');
  deepStrictEqual(damaged!.map(([file]) => file), ['notes/lore/facts/fct_target.md']);
  await rm(join(root, 'notes/lore/facts/fct_target.md'));
  deepStrictEqual(await update('notes/lore/facts/fct_target.md'),
    [[path, 'link-unresolved:5:3', 'link-unresolved:5:21']]);
});

test('handles moved folders, links, exclusions and configuration changes', async (t) => {
  const [root, outside] = await copies(t, 'fog-harbor', 'star-harbor') as [string, string];
  const indexes = new ProjectIndexes();
  await indexes.get(root);
  await mkdir(join(root, 'notes/archive'));
  await rename(join(root, 'notes/content/countries'), join(root, 'notes/archive/countries'));
  const away = await indexes.update(root, ['notes/content/countries', 'notes/archive/countries']);
  strictEqual(away?.entries.length, 5);
  strictEqual(away.problems[0]?.diagnostics[0]?.code, 'reference-missing');
  await rename(join(root, 'notes/archive/countries'), join(root, 'notes/content/countries'));
  const back = await indexes.update(root, ['notes/content/countries']);
  strictEqual(back?.entries.length, 6);
  deepStrictEqual(back.problems, []);

  await symlink(join(outside, 'notes/content/characters'),
    join(root, 'notes/lore/facts/linked'), 'junction');
  await writeFile(join(root, 'notes/loose.md'), 'outside every type directory');
  const ignored = await indexes.update(root,
    ['notes/lore/facts/linked/' + sharedId + '.md', 'notes/loose.md', '.worldbook/used-ids/x']);
  deepStrictEqual(ignored, back);

  const config = join(root, '.worldbook/config.yaml');
  const source = await readFile(config, 'utf8');
  await writeFile(config, source.replace('notes/ideas]', 'notes/lore/facts]'));
  strictEqual((await indexes.update(root, ['.worldbook/config.yaml']))?.entries.length, 5);
  await writeFile(config, 'types: [');
  await rejects(indexes.update(root, ['.worldbook/config.yaml']), ConfigError);
  await writeFile(config, source);
  strictEqual((await indexes.update(root, ['.worldbook/config.yaml']))?.entries.length, 6);
});

test('prefers unsaved text until it is undone, and keeps overlapping updates in order', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const unsaved = new Map<string, string>();
  const indexes = new ProjectIndexes((path) => unsaved.get(path));
  const before = await indexes.get(root);
  const file = join(root, actorPath);
  const text = await readFile(file, 'utf8');
  unsaved.set(file, text.replace('cty_f3w8ma2k7d9p', 'cty_unknown'));
  const edited = await indexes.update(root, [actorPath]);
  deepStrictEqual(problems(edited), [[actorPath, 'reference-missing:8:13']]);
  deepStrictEqual(await indexes.rebuild(root), edited);
  strictEqual(await readFile(file, 'utf8'), text);
  unsaved.delete(file);
  const copy = 'notes/content/characters/copy.md';
  await writeFile(join(root, copy), text);
  const updates = [indexes.update(root, [actorPath]), indexes.update(root, [copy])];
  deepStrictEqual((await Promise.all(updates)).map((index) => index?.entries.length), [6, 7]);
  await rm(join(root, copy));
  deepStrictEqual(await indexes.update(root, [copy]), before);
});

const ORBIT = `schema_version: 1
project_id: orbit-test
language: en
name_field: title
types:
  star:
    label: Star
    prefix: str
    directory: stars
    references: {near: {target: star, many: true}}
`;

test('leaves files without an ID and a type alone when the project asks for it', () => {
  const lost = 'str_7km2x9qp4n8h';
  const sources = Object.entries({
    a: '---\nid: str_a\ntype: star\nnear: [README, tags]\n---\n[[README]]\n',
    README: '# About this folder\n',
    empty: '',
    tags: '---\ntitle: Tags\ntags: [red]\n---\n',
    blank: '---\nid:\ntype: ""\n---\n',
    // Each of these is more likely an entry with a mistake.
    idOnly: '---\nid: str_b\n---\n',
    typeOnly: '---\ntype: star\n---\n',
    numberId: '---\nid: 7\n---\n',
    yaml: '---\ntitle: [\n---\n',
    unclosed: '---\ntitle: Open\n',
    list: '---\n- title\n---\n',
    [lost]: '# Lost its fields\n',
  }).map(([name, text]) => ({ path: 'stars/' + name + '.md', text }));
  const build = (setting: string) => {
    const config = parseProjectConfig(ORBIT + setting);
    return buildProjectIndex('root', config, [
      ...sources.map((source) => parseEntryFile(source, config)),
      parseEntryFile({ path: 'stars/locked.md' }, config),
    ]);
  };
  const reported = [
    ['stars/idOnly.md', 'field-missing:1:1'],
    ['stars/list.md', 'front-matter-not-mapping:2:1'],
    ['stars/locked.md', 'file-unreadable:1:1'],
    ['stars/numberId.md', 'field-invalid:2:5'],
    ['stars/' + lost + '.md', 'front-matter-missing:1:1'],
    ['stars/typeOnly.md', 'field-missing:1:1'],
    ['stars/unclosed.md', 'front-matter-unclosed:1:1'],
    ['stars/yaml.md', 'yaml-syntax:3:1'],
  ];
  const ignoring = build('ignore_plain_files: true\n');
  deepStrictEqual(problems(ignoring), [
    // Files that are left alone do not hide that the entry does not exist.
    ['stars/a.md', 'reference-missing:4:8', 'reference-missing:4:16', 'link-unresolved:6:3'],
    ...reported,
  ]);
  const plain = [
    ['stars/README.md', 'front-matter-missing:1:1'],
    ['stars/blank.md', 'field-missing:2:4'],
    ['stars/empty.md', 'front-matter-missing:1:1'],
    ['stars/tags.md', 'field-missing:1:1'],
  ];
  for (const setting of ['', 'ignore_plain_files: false\n']) {
    const index = build(setting);
    deepStrictEqual(problems(index), [...reported, ...plain].sort(([a], [b]) => a! < b! ? -1 : 1));
    deepStrictEqual(index.entries, ignoring.entries);
  }
});

test('follows edits that turn a plain file into an entry and back', async (t) => {
  const [root] = await copies(t, 'fog-harbor') as [string];
  const config = join(root, '.worldbook/config.yaml');
  await writeFile(config, 'ignore_plain_files: true\n' + await readFile(config, 'utf8'));
  const path = 'notes/content/characters/guide.md';
  const actor = join(root, actorPath);
  await writeFile(actor, await readFile(actor, 'utf8') + '\n[[guide]]\n');
  const unsaved = new Map<string, string>();
  const indexes = new ProjectIndexes((file) => unsaved.get(file));
  const check = async (entries: number, codes: string[]) => {
    const index = await indexes.update(root, [path]);
    strictEqual(index!.entries.length, entries);
    deepStrictEqual(index!.problems.flatMap(({ diagnostics }) =>
      diagnostics.map(({ code }) => code)), codes);
    deepStrictEqual(await new ProjectIndexes((file) => unsaved.get(file)).get(root), index);
  };
  await indexes.get(root);
  await check(6, ['link-unresolved']);
  await writeFile(join(root, path), '# Guide\n');
  await check(6, ['link-unresolved']);
  unsaved.set(join(root, path), '---\nid: guide\n---\n');
  await check(7, ['field-missing']);
  unsaved.set(join(root, path), '---\nid: guide\ntype: character\n---\n');
  await check(7, []);
  unsaved.set(join(root, path), '---\ntype: character\n---\n');
  await check(6, ['field-missing']);
  unsaved.set(join(root, path), '---\nname_zh_tw: 說明\n---\n');
  await check(6, ['link-unresolved']);
});
