import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderEntry } from '../../src/core/entry';
import { parseEntry } from '../../src/core/entry-parser';
import type { EntryDiagnostic } from '../../src/core/entry-parser';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';

const fixtures = 'tests/fixtures';
const fogConfig = parseProjectConfig(
  readFileSync(join(fixtures, 'fog-harbor/.worldbook/config.yaml'), 'utf8'),
);

const planetConfig = parseProjectConfig(`schema_version: 1
project_id: orbit-test
language: en
name_field: title
types:
  star:
    label: Star
    prefix: str
    directory: stars
  planet:
    label: Planet
    prefix: pln
    directory: planets
    references:
      orbits: {target: star}
      moons: {target: planet, many: true}
`);

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    return item.isDirectory() ? markdownFiles(path) : item.name.endsWith('.md') ? [path] : [];
  });
}

function codes(diagnostics: EntryDiagnostic[]) {
  return diagnostics.map(({ code, line, column, field }) => ({ code, line, column, field }));
}

test('reads configured references from both P1 projects', () => {
  const character = fogConfig.types.find((type) => type.key === 'character')!;
  deepStrictEqual(character.references, [{ field: 'countries', target: 'country', isMany: true }]);
  const relationship = fogConfig.types.find((type) => type.key === 'relationship')!;
  deepStrictEqual(relationship.references.map((item) => [item.field, item.isMany]),
    [['from', false], ['to', false], ['event', false]]);
  strictEqual(fogConfig.types.find((type) => type.key === 'country')!.references.length, 0);
  strictEqual(planetConfig.types[1]!.references[0]!.isMany, false);
});

test('parses every P1 entry without diagnostics and maps names, aliases and references', () => {
  for (const project of ['fog-harbor', 'star-harbor']) {
    const config = parseProjectConfig(
      readFileSync(join(fixtures, project, '.worldbook/config.yaml'), 'utf8'),
    );
    const files = markdownFiles(join(fixtures, project, 'notes'));
    strictEqual(files.length, 6);
    for (const file of files) {
      const { entry, diagnostics } = parseEntry(readFileSync(file, 'utf8'), config);
      deepStrictEqual(diagnostics, [], file);
      ok(entry && file.endsWith(entry.id + '.md'), file);
      ok(entry.type && entry.name !== entry.id, file);
    }
  }
  const source = readFileSync(
    join(fixtures, 'fog-harbor/notes/content/characters/chr_7km2x9qp4n8h.md'), 'utf8');
  const { entry } = parseEntry(source, fogConfig);
  strictEqual(entry?.name, '送信人');
  strictEqual(entry.status, 'spec');
  strictEqual(entry.nameStatus, 'temporary');
  deepStrictEqual(entry.aliases, ['紅信使']);
  deepStrictEqual(entry.references, [{
    field: 'countries',
    target: 'country',
    values: [{ id: 'cty_f3w8ma2k7d9p', line: 8, column: 13 }],
  }]);
  const relation = parseEntry(readFileSync(
    join(fixtures, 'fog-harbor/notes/lore/relationships/rel_m4h8c7p2y9kd.md'), 'utf8'), fogConfig);
  deepStrictEqual(relation.entry?.references.map((item) => item.values), [
    [{ id: 'chr_7km2x9qp4n8h', line: 6, column: 7 }],
    [{ id: 'chr_j2m6k8q3d9vw', line: 7, column: 5 }],
    [{ id: 'evt_n7d4k2q9w3xp', line: 9, column: 8 }],
  ]);
});

test('reads a custom name field, legacy IDs and unknown fields with CRLF and BOM', () => {
  const source = '\uFEFF---\r\nid: kepler-b\r\ntype: planet\r\ntitle: Kepler B\r\n' +
    'former_names: [KB-1]\r\nmoons:\r\n  - pln_moon1\r\n  - pln_moon2\r\n' +
    'orbits: str_sun\r\ncolor: teal\r\n---\r\n\r\n# Kepler B\r\n';
  const { entry, diagnostics } = parseEntry(source, planetConfig);
  deepStrictEqual(diagnostics, []);
  strictEqual(entry?.id, 'kepler-b');
  strictEqual(entry.name, 'Kepler B');
  deepStrictEqual(entry.formerNames, ['KB-1']);
  strictEqual(entry.fields.color, 'teal');
  deepStrictEqual(entry.references, [
    { field: 'orbits', target: 'star', values: [{ id: 'str_sun', line: 9, column: 9 }] },
    { field: 'moons', target: 'planet', values: [
      { id: 'pln_moon1', line: 7, column: 5 },
      { id: 'pln_moon2', line: 8, column: 5 },
    ] },
  ]);
  const unnamed = parseEntry('---\nid: pln_x\ntype: planet\ntitle: ""\n---\n', planetConfig);
  strictEqual(unnamed.entry?.name, 'pln_x');
  deepStrictEqual(unnamed.diagnostics, []);
  const draft = renderEntry('pln_y', planetConfig.types[1]!, 'title', '', '');
  deepStrictEqual(parseEntry(draft, planetConfig).diagnostics, []);
});

test('locates damage in the whole file and skips the entry when it cannot be identified', () => {
  const cases: [string, ReturnType<typeof codes>][] = [
    ['# Only a heading\n', [{ code: 'front-matter-missing', line: 1, column: 1, field: undefined }]],
    ['---\nid: pln_a\n', [{ code: 'front-matter-unclosed', line: 1, column: 1, field: undefined }]],
    ['---\nid: pln_a\ntype: planet\nmoons: [pln_b\n---\n',
      [{ code: 'yaml-syntax', line: 5, column: 1, field: undefined }]],
    ['---\nid: pln_a\ntype: planet\nid: pln_b\n---\n',
      [{ code: 'yaml-syntax', line: 4, column: 1, field: undefined }]],
    ['---\n- pln_a\n---\n', [{ code: 'front-matter-not-mapping', line: 2, column: 1,
      field: undefined }]],
    ['---\ntype: planet\n---\n', [{ code: 'field-missing', line: 1, column: 1, field: 'id' }]],
    ['---\ntype: planet\nid: ""\n---\n', [{ code: 'field-missing', line: 3, column: 5,
      field: 'id' }]],
    ['---\ntype: planet\nid: 42\n---\n', [{ code: 'field-invalid', line: 3, column: 5,
      field: 'id' }]],
  ];
  for (const [source, expected] of cases) {
    const result = parseEntry(source, planetConfig);
    strictEqual(result.entry, undefined, source);
    deepStrictEqual(codes(result.diagnostics).slice(0, 1), expected, source);
  }
  const duplicate = parseEntry('---\nid: a\nid: b\n---\n', planetConfig);
  strictEqual(duplicate.diagnostics[0]?.yamlCode, 'DUPLICATE_KEY');
});

test('keeps an identified entry when only some fields are wrong', () => {
  const source = '---\nid: pln_a\ntype: planet\nstatus: final\nname_status: confirmed\n' +
    'title: [Bad]\naliases: Lone\nmoons: [pln_b, 7, pln_c]\norbits: [str_sun]\n---\n';
  const { entry, diagnostics } = parseEntry(source, planetConfig);
  deepStrictEqual(codes(diagnostics), [
    { code: 'field-invalid', line: 4, column: 9, field: 'status' },
    { code: 'field-invalid', line: 6, column: 8, field: 'title' },
    { code: 'field-invalid', line: 7, column: 10, field: 'aliases' },
    { code: 'field-invalid', line: 9, column: 9, field: 'orbits' },
    { code: 'field-invalid', line: 8, column: 16, field: 'moons' },
  ]);
  ok(entry);
  strictEqual(entry.status, undefined);
  strictEqual(entry.nameStatus, 'confirmed');
  strictEqual(entry.name, 'pln_a');
  deepStrictEqual(entry.aliases, []);
  deepStrictEqual(entry.references.map((item) => item.values.map((value) => value.id)),
    [[], ['pln_b', 'pln_c']]);
  const unknown = parseEntry('---\nid: x_a\ntype: comet\n---\n', planetConfig);
  deepStrictEqual(codes(unknown.diagnostics),
    [{ code: 'type-unknown', line: 3, column: 7, field: 'type' }]);
  ok(unknown.entry);
  strictEqual(unknown.entry.type, undefined);
  deepStrictEqual(unknown.entry.references, []);
});

test('a damaged file in a batch does not affect the files after it', () => {
  const good = readFileSync(
    join(fixtures, 'fog-harbor/notes/content/characters/chr_7km2x9qp4n8h.md'), 'utf8');
  // Each level doubles the previous one, so expanding it exceeds the YAML alias limit.
  const expansion = Array.from({ length: 12 }, (_, i) =>
    `k${i}: &a${i} [*a${i - 1}, *a${i - 1}]`).join('\n').replace('*a-1, *a-1', 'x');
  const batch: [string, string, number, number][] = [
    ['---\n[\n---\n', 'yaml-syntax', 3, 1],
    ['---\ntype: event\nid: *missing\n---\n', 'yaml-alias', 3, 5],
    ['---\n' + expansion + '\nid: a\n---\n', 'yaml-alias', 3, 10],
    ['', 'front-matter-missing', 1, 1],
  ];
  const results = [...batch.map(([source]) => source), good]
    .map((source) => parseEntry(source, fogConfig));
  batch.forEach(([source, code, line, column], index) => {
    const result = results[index]!;
    strictEqual(result.entry, undefined, source);
    deepStrictEqual(codes(result.diagnostics), [{ code, line, column, field: undefined }], source);
  });
  strictEqual(results.at(-1)?.entry?.name, '送信人');
  deepStrictEqual(results.at(-1)?.diagnostics, []);
});

test('rejects references that cannot be resolved by configuration', () => {
  const base = readFileSync('templates/config.yaml', 'utf8');
  for (const bad of [
    base.replace('{target: country, many: true}', '{target: planet, many: true}'),
    base.replace('{target: country, many: true}', '{target: country, many: yes}'),
    base.replace('{target: country, many: true}', '{many: true}'),
    base.replace('countries: {target', 'status: {target'),
    base.replace('countries: {target', 'name_zh_tw: {target'),
    base.replace('countries: {target: country, many: true}', 'countries: [country]'),
  ]) {
    throws(() => parseProjectConfig(bad), ConfigError, bad);
  }
});
