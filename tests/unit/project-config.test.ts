import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { readFileSync } from 'node:fs';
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

test('reads optional search fields and rejects keys that already have a meaning', () => {
  const withFields = (value: string) =>
    parseProjectConfig(source + '\nsearch_fields: ' + value + '\n');
  deepStrictEqual(parseProjectConfig(source).searchFields, []);
  deepStrictEqual(withFields('[name_en, name_ja, name_en]').searchFields, ['name_en', 'name_ja']);
  for (const bad of ['name_en', '[1]', '[""]', '[aliases]', '[name_zh_tw]', '[countries]']) {
    throws(() => withFields(bad), ConfigError, bad);
  }
});
