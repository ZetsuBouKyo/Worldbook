import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, listUndeclaredReferences, parseEntryFile } from '../../src/core/project-index';
import { findRelatedEntries } from '../../src/core/related-entries';

const CONFIG = `schema_version: 1
project_id: shifts
language: zh_tw
name_field: title
ignore_references: [confused_with]
types:
  character: {label: 角色, prefix: chr, directory: notes}
  country: {label: 國度, prefix: cty, directory: notes}
  event:
    label: 事件
    prefix: evt
    directory: notes
    references: {participants: {target: character, many: true}}
`;
const TYPES: Record<string, string> = { chr: 'character', cty: 'country', evt: 'event' };
const MARA = 'chr_aaaaaaaaaaa1';
const NOEL = 'chr_aaaaaaaaaaa2';
const WATCH = 'evt_aaaaaaaaaaa1';

function load(files: Record<string, string>, source = CONFIG) {
  const config = parseProjectConfig(source);
  return buildProjectIndex('root', config, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({
      path: 'notes/' + id + '.md',
      text: '---\nid: ' + id + '\ntype: ' + TYPES[id.slice(0, 3)] +
        '\ntitle: ' + id + '\nstatus: spec\n' + fields + '---\n\n內容。\n',
    }, config)));
}

test('undeclared IDs count as references at any depth, with their path', () => {
  const index = load({
    [MARA]: '', [NOEL]: '',
    [WATCH]: 'participants: [' + MARA + ']\nshifts:\n  - keeper: ' + NOEL + '\n    lead: ' + MARA +
      '\nconfused_with: ' + NOEL + '\nlog: {confused_with: ' + NOEL + ', known_by: [' + NOEL + ']}\n' +
      'known_by: [' + NOEL + ']\ntopic: event_introduction\n',
  });
  const [event] = index.entriesById.get(WATCH)!;
  deepStrictEqual(listUndeclaredReferences(index, event!).map(({ field, id, line, column }) =>
    [field, id, line, column]), [['shifts.keeper', NOEL, 8, 13], ['shifts.lead', MARA, 9, 11]]);
  deepStrictEqual(index.problems, []);
  // The declared field explains the relation to Mara better, so it is the one listed.
  deepStrictEqual(findRelatedEntries(index, event!).map(({ entry, field, isUndeclared }) =>
    [entry.id, field, isUndeclared]),
  [[MARA, 'participants', undefined], [NOEL, 'shifts.keeper', true]]);
  deepStrictEqual(findRelatedEntries(index, index.entriesById.get(NOEL)![0]!)
    .map(({ entry, kind, field }) => [entry.id, kind, field]),
  [[WATCH, 'backlink', 'shifts.keeper']]);
});

test('only IDs with the prefix of a type are reported when no entry uses them', () => {
  const index = load({
    [WATCH]: 'witness: chr_0000000000zz\ntopic: event_introduction\nconfused_with: chr_0000000000zy\n' +
      'code: tower\n',
  });
  deepStrictEqual(index.problems.flatMap(({ diagnostics }) => diagnostics.map((item) =>
    [item.code, item.field, item.id, item.line, item.column])),
  [['field-id-unresolved', 'witness', 'chr_0000000000zz', 6, 10]]);
});

test('undeclared references join the background after declared ones and give way first', () => {
  const index = load({
    [MARA]: '', [NOEL]: '',
    [WATCH]: 'keeper: ' + MARA + '\nparticipants: [' + NOEL + ']\n',
  });
  const run = (backgroundLimit: number) => buildContext(index, {
    ...createTask('new-character'), position: WATCH, overrides: { backgroundLimit },
  }, { text: '' });
  const all = run(1000);
  deepStrictEqual(all.items.filter(({ distance }) => distance === 1).map(({ entry, priority }) =>
    [entry.id, priority]), [[NOEL, 2], [MARA, 3]]);
  const [first, second, third] = all.items.map(({ tokens }) => tokens);
  const tight = run(first! + second! + third! - 1);
  deepStrictEqual(tight.omitted.map(({ entry, cause }) => [entry.id, cause]), [[MARA, 'over-budget']]);
  // Core types are kept early, but not when only an undeclared field leads to them.
  const home = buildContext(load({ [MARA]: 'home: cty_aaaaaaaaaaa1\n', cty_aaaaaaaaaaa1: '' }),
    { ...createTask('new-character'), position: MARA }, { text: '' });
  deepStrictEqual(home.items.map(({ entry, priority }) => [entry.id, priority]),
    [['cty_aaaaaaaaaaa1', 3], [MARA, 1]]);
});

test('ignored fields cannot be paths, reserved or declared, and paths cannot be declared', () => {
  const field = (source: string) => {
    try {
      parseProjectConfig(source);
      return undefined;
    } catch (error) {
      return (error as { field: string }).field;
    }
  };
  for (const value of ['[a.b]', '[known_by]', '[participants]', '[1]', 'text']) {
    strictEqual(field(CONFIG.replace('[confused_with]', value)), 'ignore_references', value);
  }
  strictEqual(field(CONFIG.replace('{participants:', '{shifts.keeper:')),
    'event.references.shifts.keeper');
  deepStrictEqual(parseProjectConfig(CONFIG.replace(/^ignore.*\n/m, '')).ignoredReferences, []);
  throws(() => parseProjectConfig(''));
});
