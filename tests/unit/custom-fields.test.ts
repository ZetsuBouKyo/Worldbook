import { deepStrictEqual, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { parse } from 'yaml';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { filterEntries, listSearched, listTags } from '../../src/core/entry-filter';
import { suggestFields } from '../../src/core/field-suggestions';
import { suggestValues } from '../../src/core/fixed-values';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { suggestReferences } from '../../src/core/reference-lookup';

const CONFIG = `schema_version: 1
project_id: fields
language: zh_tw
name_field: name
search_fields: [name_en]
types:
  character:
    label: 角色
    prefix: chr
    directory: characters
    fields:
      playable: {values: [true, false]}
      gender: {values: [女, 男, "true"]}
      traits: {values: [勇敢, 謹慎, "a, b", "x: y"], many: true}
      height: {}
      name_en: {}
  chore:
    label: 待辦
    prefix: chr2
    directory: chores
    search: false
    context: false
    references:
      depends_on: {target: chore, many: true}
      about: {target: character}
    fields:
      status: {values: [ready, in_progress, deprecated]}
`;
const config = parseProjectConfig(CONFIG);

function build(files: Record<string, string>) {
  return buildProjectIndex('.', config, Object.entries(files).map(([path, header]) =>
    parseEntryFile({ path, text: '---\n' + header + '\n---\n內文\n' }, config)));
}

/** Reads the type of a character with further settings, or says where they are wrong. */
function check(settings: string): string {
  try {
    const { warnings } = parseProjectConfig(CONFIG.replace(
      /    fields:\n      playable[^]*?(?=  chore:)/, settings.replace(/^/gm, '    ') + '\n'));
    return warnings.map(({ code, name, line }) => [code, name, line].join(' ')).join();
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    return [error.reason, error.field, error.place?.line].join(' ');
  }
}

test('reads the fields of a type and explains wrong ones', () => {
  const [character, chore] = config.types;
  deepStrictEqual(character!.fields, [
    { field: 'playable', values: [true, false] },
    { field: 'gender', values: ['女', '男', 'true'] },
    { field: 'traits', values: ['勇敢', '謹慎', 'a, b', 'x: y'], isMany: true },
    { field: 'height' }, { field: 'name_en' },
  ]);
  deepStrictEqual(config.warnings, []);
  deepStrictEqual([character!.isSearched, character!.isInContext], [true, true]);
  deepStrictEqual([chore!.isSearched, chore!.isInContext], [false, false]);
  strictEqual(check(''), '');
  strictEqual(check('fields:\n  a: {vales: [x]}'), 'setting-unknown vales 12');
  strictEqual(check('fields:\n  a: {values: []}'), 'missing character.fields.a.values 12');
  strictEqual(check('fields:\n  a:\n    values:\n      - x\n      - x'),
    'repeated character.fields.a.values[1] 15');
  strictEqual(check('fields:\n  a: {values: [1, [2]]}'), 'choice character.fields.a.values[1] 12');
  strictEqual(check('fields:\n  a: {values: [1, "1", true, "true"]}'), '');
  strictEqual(check('fields:\n  a.b: {}'), 'nested character.fields.a.b 11');
  for (const field of ['name', 'id', 'visibility']) {
    strictEqual(check('fields:\n  ' + field + ': {}'), 'taken character.fields.' + field + ' 12');
  }
  strictEqual(check('references:\n  pal: {target: character}\nfields:\n  pal: {}'),
    'taken character.fields.pal 14');
  strictEqual(check('search: 1'), 'flag character.search 11');
  strictEqual(check('context: no thanks'), 'flag character.context 11');
  strictEqual(check('fields:\n  status: {}'), 'missing character.fields.status.values 12');
  strictEqual(check('fields:\n  status: {values: [1]}'),
    'text character.fields.status.values[0] 12');
  strictEqual(check('fields:\n  status: {values: [x], many: true}'),
    'needs-one character.fields.status.many 12');
});

test('accepts the statuses of the type only', () => {
  const index = build({
    'a.md': 'id: T-001\ntype: chore\nstatus: in_progress',
    'b.md': 'id: T-002\ntype: chore\nstatus: draft',
    'c.md': 'id: chr_1\ntype: character\nstatus: draft',
    'd.md': 'id: chr_2\ntype: character\nstatus: ready',
  });
  deepStrictEqual(index.problems.map(({ path, diagnostics }) =>
    [path, diagnostics.map(({ code, field }) => code + ' ' + field)]),
  [['b.md', ['field-invalid status']], ['d.md', ['field-invalid status']]]);
  deepStrictEqual(filterEntries(index, { statuses: ['in_progress'] }).map(({ id }) => id), ['T-001']);
});

/** Shows the items, and the line after the first one was accepted. */
function suggest(marked: string): [string[], string] | undefined {
  const at = marked.indexOf('¦');
  const text = marked.replace('¦', '');
  const result = suggestValues(text, at, { config });
  return result && [result.items,
    text.slice(0, result.start) + (result.items[0] ?? '') + text.slice(result.end)];
}

test('suggests the names of fields that the type declares and the entry lacks', () => {
  const list = (marked: string) => suggestFields(marked.replace('¦', ''), marked.indexOf('¦'),
    { config })!.items;
  const person = (lines: string) => '---\ntype: character\n' + lines + '\n---\n';
  deepStrictEqual(list(person('p¦')), [{ field: 'playable', shape: 'value' }]);
  deepStrictEqual(list(person('playable: true\np¦')), []);
  deepStrictEqual(list('---\ntype: chore\np¦\n---\n').map(({ field }) => field), ['depends_on']);
  deepStrictEqual(list(person('tra¦')), [{ field: 'traits', shape: 'value', isList: true }]);
  deepStrictEqual(list(person('hei¦')), [{ field: 'height' }]);
  deepStrictEqual(list('---\ntype: chore\nstat¦\n---\n')[0], { field: 'status', shape: 'value' });
  // Names that can also be searched are listed once.
  strictEqual(list(person('name_en¦')).length, 1);
});

test('reports values that the type does not list', () => {
  const report = (lines: string) => {
    const index = build({ 'a.md': 'id: chr_1\ntype: character\n' + lines });
    strictEqual(index.entries.length, 1, lines);
    return index.problems.flatMap(({ diagnostics }) => diagnostics.map(
      ({ code, field, value, line, column }) => [code, field, value, line, column].join(' ')));
  };
  for (const fine of [
    'playable: true', 'gender: "true"', 'gender: 男 # 註解', 'traits: [勇敢, "a, b"]',
    'traits:\n  - 謹慎', 'traits: 勇敢', 'traits: []', 'playable:', 'gender: ""',
    'gender: []', 'height: [1, 2]', 'height: anything', 'weight: [x]',
  ]) {
    deepStrictEqual(report(fine), [], fine);
  }
  deepStrictEqual(report('playable: "true"'), ['value-unlisted playable "true" 4 11']);
  deepStrictEqual(report('gender: true'), ['value-unlisted gender true 4 9']);
  deepStrictEqual(report('traits: [勇敢, 懶散, 1]'),
    ['value-unlisted traits 懶散 4 14', 'value-unlisted traits 1 4 18']);
  deepStrictEqual(report('traits:\n  - 勇敢\n  - 懶散 # 註解'), ['value-unlisted traits 懶散 6 5']);
  deepStrictEqual(report('gender: [女]'), ['value-not-single gender [女] 4 9']);
  deepStrictEqual(report('gender:\n  - 女\n  - 男'), ['value-not-single gender - 女 5 3']);
  deepStrictEqual(report('gender: {a: 1}'), ['value-unlisted gender {a: 1} 4 9']);
});

test('suggests the values of fields', () => {
  const chore = (line: string) => '---\ntype: chore\n' + line + '\n---\n';
  const all = ['ready', 'in_progress', 'deprecated'];
  deepStrictEqual(suggest(chore('status: ¦')), [all, chore('status: ready')]);
  deepStrictEqual(suggest(chore('status: in¦')), [['in_progress'], chore('status: in_progress')]);
  // A value that is complete, or unknown, can be replaced with any other. Comments stay.
  deepStrictEqual(suggest(chore('status: in_pro¦gress   # later')),
    [all, chore('status: ready   # later')]);
  deepStrictEqual(suggest(chore('status: done¦')), [all, chore('status: ready')]);
  deepStrictEqual(suggest(chore('status: ¦ # later')), [all, chore('status: ready # later')]);
  deepStrictEqual(suggest(chore('status: "¦"')), [all, chore('status: ready')]);
  deepStrictEqual(suggest(chore('status: ¦\r')), [all, chore('status: ready\r')]);
  deepStrictEqual(suggest(chore('visibility: p¦')), [['player'], chore('visibility: player')]);
  // Unfinished YAML is normal while typing.
  for (const typed of ['*a', '{', '"re', '[', '- ', '!x', '&a']) {
    suggest(chore('status: ' + typed + '¦'));
  }

  const person = (lines: string) => '---\ntype: character\n' + lines + '\n---\n';
  deepStrictEqual(suggest(person('status: ¦'))![0], ['idea', 'draft', 'spec', 'deprecated']);
  deepStrictEqual(suggest(person('name_status: ¦'))![0], ['unnamed', 'temporary', 'confirmed']);
  deepStrictEqual(suggest(person('external_use: ¦'))![0], ['allowed', 'confirm', 'forbidden']);
  deepStrictEqual(suggest(person('playable: true¦'))![0], ['true', 'false']);
  deepStrictEqual(suggest(person('gender: ¦'))![0], ['女', '男', '"true"']);
  for (const other of [
    'status: ¦# later', 'height: ¦', 'constructor: ¦', 'status:¦', 'sta¦tus: draft', 'gender: [¦]', 'status: a # ¦',
  ]) {
    strictEqual(suggest(person(other)), undefined, other);
  }
  // Files that are no entries of a known type use the names in their own way.
  strictEqual(suggest('---\nstatus: ¦\n---\n'), undefined);
  strictEqual(suggest('---\ntype: character\n---\nstatus: ¦\n'), undefined);
});

test('suggests the items of lists in each form', () => {
  const person = (lines: string) => '---\ntype: character\n' + lines + '\n---\n';
  const all = ['勇敢', '謹慎', '"a, b"', '"x: y"'];
  for (const [before, after] of [
    ['traits: ¦', 'traits: [勇敢]'],
    ['traits: [¦]', 'traits: [勇敢]'],
    ['traits: [ ¦ ]', 'traits: [ 勇敢 ]'],
    ['traits: [謹慎, ¦]', 'traits: [謹慎, 勇敢]'],
    ['traits: [謹¦慎, 固執]', 'traits: [勇敢, 固執]'],
    ['traits: ["a, b¦", 謹慎]', 'traits: [勇敢, 謹慎]'],
    ['traits: [\n  謹慎, # one\n  謹慎¦\n]', 'traits: [\n  謹慎, # one\n  勇敢\n]'],
    ['traits:\n  - 謹慎\n  - ¦', 'traits:\n  - 謹慎\n  - 勇敢'],
    ['traits:\n  - ¦ # one', 'traits:\n  - 勇敢 # one'],
    ['traits:\n- 謹慎¦ # one\nheight: 3', 'traits:\n- 勇敢 # one\nheight: 3'],
  ] as const) {
    const [items, text] = suggest(person(before))!;
    deepStrictEqual(items, before === 'traits: ¦' ? all.map((item) => '[' + item + ']') : all, before);
    strictEqual(text, person(after));
  }
  for (const other of [
    'traits: ¦\n  - 謹慎', 'traits: [謹慎 ¦, 固執]', 'traits: [謹慎] ¦', 'traits:\n  ¦',
  ]) {
    strictEqual(suggest(person(other)), undefined, other);
  }
  // Reading the file again gives the declared value.
  const read = (place: string) => suggestValues(
    person(place).replace('¦', ''), person(place).indexOf('¦'), { config })!.items;
  const { values } = config.types[0]!.fields[2]!;
  deepStrictEqual(read('traits: [¦]').map((item) => parse('[' + item + ']')[0]), values);
  deepStrictEqual(read('traits:\n  - ¦').map((item) => parse('- ' + item)[0]), values);
});

test('keeps types out of the search and the background', () => {
  const index = build({
    'a.md': 'id: chr_1\ntype: character\nname: 燈塔看守\ntags: [燈]',
    'b.md': 'id: T-001\ntype: chore\nname: 燈塔看守人\nabout: chr_1\ntags: [雜務]',
    'c.md': 'id: T-002\ntype: chore\ndepends_on: [T-001]',
  });
  deepStrictEqual(listSearched(index, index.entries).map(({ id }) => id), ['chr_1']);
  deepStrictEqual(listTags(index), ['燈']);
  const text = '---\ntype: chore\ndepends_on: [T-]\n---\n';
  deepStrictEqual(suggestReferences(text, text.indexOf(']'), index)!.items
    .map(({ entry }) => entry.id).sort(), ['T-001', 'T-002']);

  const list = (pinned: string[], text: string) =>
    buildContext(index, { ...createTask('new-character'), pinned }, { text })
      .items.map(({ entry }) => entry.id).sort();
  // Neither a longer name, a link nor a reference to the character brings the chore in.
  deepStrictEqual(list([], '燈塔看守人 [[T-001]]'), ['chr_1']);
  deepStrictEqual(list(['T-001'], ''), ['T-001', 'chr_1']);
});
