import { strictEqual, throws } from 'node:assert';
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
