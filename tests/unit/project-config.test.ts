import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';

const source = readFileSync('templates/config.yaml', 'utf8');

test('reads P1 projects with optional templates and preserves configured name fields', () => {
  for (const name of ['fog-harbor', 'star-harbor']) {
    const file = 'tests/fixtures/' + name + '/.worldbook/config.yaml';
    const config = parseProjectConfig(readFileSync(file, 'utf8'));
    strictEqual(config.projectId, name);
    strictEqual(config.nameField, 'name_zh_tw');
    strictEqual(config.types.length, 5);
    strictEqual(config.types.find((type) => type.key === 'event')?.template, undefined);
  }
});

test('rejects malformed YAML, unsupported versions and missing type data', () => {
  for (const bad of [
    'types: [',
    source.replace('schema_version: 1', 'schema_version: 2'),
    source.replace('label: 國度', 'label: null'),
    source.replace('prefix: cty', 'prefix: !custom cty'),
    source + '\nproject_id: duplicate',
  ]) {
    throws(() => parseProjectConfig(bad), ConfigError);
  }
});

test('rejects absolute paths, traversal and reserved locations before writing', () => {
  for (const path of ['../escape', '/outside', 'C:/tmp', 'notes\\..\\escape', '.git/hooks']) {
    const bad = source.replace('notes/content/countries', JSON.stringify(path));
    throws(() => parseProjectConfig(bad), ConfigError);
  }
  throws(() => parseProjectConfig(source.replace('country.md', '../country.md')), ConfigError);
});

test('reads the layers of each mode and rejects unknown modes and other values', () => {
  const read = (value: string) =>
    parseProjectConfig(source + '\ncontext: ' + value + '\n').contextDepth;
  deepStrictEqual(parseProjectConfig(source).contextDepth, {});
  deepStrictEqual(read('{}'), {});
  deepStrictEqual(read('{depth: {new-chapter: 2, free-ideas: 0}}'),
    { 'new-chapter': 2, 'free-ideas': 0 });
  for (const bad of ['2', '{depth: 2}', '{depth: {chapter: 2}}', '{depth: {new-chapter: -1}}',
    '{depth: {new-chapter: 1.5}}', '{depth: {new-chapter: all}}', '{depth: {new-chapter: }}']) {
    throws(() => read(bad), ConfigError, bad);
  }
});

/** Marks the place with `¦` before it, and checks that the message points there. */
function reject(marked: string, field: string, reason: string, others: string[] = []): void {
  const offset = marked.indexOf('¦');
  const before = marked.slice(0, offset).split('\n');
  throws(() => parseProjectConfig(marked.replace('¦', '')), (error) => {
    const { place, warnings } = error as ConfigError;
    deepStrictEqual(
      [(error as ConfigError).field, (error as ConfigError).reason, place?.line, place?.column],
      [field, reason, before.length, before.at(-1)!.length + 1], marked.slice(0, 80));
    deepStrictEqual(warnings.map(({ name }) => name), others);
    return true;
  });
}

test('says why and where the configuration cannot be used', () => {
  const lines = source.replace(/\r\n/g, '\n');
  reject(lines.replace('  country:', '  ¦country:').replace('    label: 國度\n', ''),
    'country.label', 'missing');
  reject(lines.replace('label: 國度', '¦label: [國度]'), 'country.label', 'text');
  reject(lines.replace('prefix: cty', '¦prefix: c/ty'), 'country.prefix', 'prefix');
  reject(lines.replace(/exclude: .*/, '¦exclude: notes'), 'exclude', 'list');
  reject(lines.replace('{target: country, many', '{¦target: contry, many'),
    'character.references.countries.target', 'target-unknown');
  reject(lines.replace('- 利用', '- {¦label: 信任}'), 'relationship.kinds[5].label', 'repeated');
  reject(lines + 'context: {depth: {¦chapter: 2}}\n', 'context.depth.chapter', 'mode');
  reject(lines + '¦language: en\n', 'YAML', 'yaml-duplicate');
  reject(lines.replace('  country:', '¦\tcountry:'), 'YAML', 'yaml-tab');
  // The misspelled setting is the real cause, so it is named as well.
  reject(lines.replace('many: true, reading_order', 'mnay: true, ¦reading_order'),
    'country.references.chapters.reading_order', 'needs-many', ['mnay']);
});

test('a newer format is not judged by what this version knows', () => {
  const newer = source.replace(/\r\n/g, '\n').replace('schema_version: 1', '¦schema_version: 2');
  reject(newer + 'timeline: {scale: day}\n', 'schema_version', 'version-newer');
  reject(newer.replace(': 2', ': "1"'), 'schema_version', 'version');
  reject(newer.replace('schema_version: 2\n', 'project_id: a\n').replace('project_id: __PROJECT_ID__\n', ''),
    'schema_version', 'missing');
});

test('names settings without effect, and the project still works', () => {
  const lines = source.replace(/\r\n/g, '\n');
  const check = (text: string) => parseProjectConfig(text).warnings.map(
    ({ code, name, other, line, length }) => [code, name, other, text.split('\n')[line - 1]!.trim(), length]);
  deepStrictEqual(check(lines), []);
  deepStrictEqual(check(lines + 'serch_fields: [name_en]\nmood: calm\n'), [
    ['setting-unknown', 'serch_fields', 'search_fields', 'serch_fields: [name_en]', 12],
    ['setting-unknown', 'mood', undefined, 'mood: calm', 4],
  ]);
  deepStrictEqual(check(lines.replace('template: country.md', 'templte: country.md')),
    [['setting-unknown', 'templte', 'template', 'templte: country.md', 7]]);
  deepStrictEqual(check(lines.replace('- {label: 手足, mutual', '- {label: 手足, mutul')),
    [['setting-unknown', 'mutul', 'mutual', '- {label: 手足, mutul: true}', 5]]);
  deepStrictEqual(check(lines.replace('prefix: fct', 'prefix: evt')),
    [['prefix-repeated', 'evt', 'event', 'prefix: evt', 3]]);
  // Several types may share a folder, and names that the author chooses are never judged.
  deepStrictEqual(check(lines.replace('notes/lore/facts', 'notes/lore/events')
    .replace('affection:', 'targt:')), []);
});

test('the projects that come with Worldbook need no change', () => {
  for (const folder of ['examples', 'tests/fixtures']) {
    for (const name of readdirSync(folder, { withFileTypes: true })) {
      if (name.isDirectory()) {
        const file = folder + '/' + name.name + '/.worldbook/config.yaml';
        deepStrictEqual(parseProjectConfig(readFileSync(file, 'utf8')).warnings, [], file);
      }
    }
  }
});

test('reads optional search fields and rejects keys that already have a meaning', () => {
  const withFields = (value: string) =>
    parseProjectConfig(source + '\nsearch_fields: ' + value + '\n');
  deepStrictEqual(parseProjectConfig(source).searchFields, []);
  deepStrictEqual(withFields('[name_en, name_ja, name_en]').searchFields, ['name_en', 'name_ja']);
  for (const bad of ['name_en', '[1]', '[""]', '[aliases]', '[name_zh_tw]', '[countries]']) {
    throws(() => withFields(bad), ConfigError, bad);
  }
});
