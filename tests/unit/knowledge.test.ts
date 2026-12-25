import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findIdAt, suggestReferences } from '../../src/core/reference-lookup';
import { findRelatedEntries } from '../../src/core/related-entries';
import { findImpact } from '../../src/narrative/impact';
import { findInformed, getAwareness, listKnowledge } from '../../src/narrative/knowledge';

const SOURCE = `schema_version: 1
project_id: knowledge
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: characters}
  event: {label: 事件, prefix: evt, directory: events, references: {participants: {target: character, many: true, knows: true}, victim: {target: character}}}
  fact: {label: 事實, prefix: fct, directory: facts}
`;
const CONFIG = parseProjectConfig(SOURCE);
const TYPES: Record<string, string> = { c: 'character', e: 'event', f: 'fact' };

function load(files: Record<string, string>, config = CONFIG): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({
      path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\nstatus: spec\n${fields}\n---\n\n原文${id}\n`,
    }, config)));
}
const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const problems = (index: ProjectIndex) => index.problems.flatMap(({ diagnostics }) =>
  diagnostics.map(({ code, field, line, column }) => [code, field, line, column]));
const PEOPLE = { c1: 'title: 送信人', c2: 'title: 港務長', c3: 'title: 賣燈人' };

test('an ID alone means full knowledge, and a mapping adds state, strength and event', () => {
  const index = load({
    ...PEOPLE, e1: '',
    f1: 'known_by:\n  - c1\n  - {who: c2, as: mistaken, strength: 80, since: e1, belief: 以為沒人發現}\n' +
      '  - who: c3\n    as: suspects\n    belief: 筆跡很眼熟\n  - {who: c1, as: can_infer, strength: 0, belief: 信封}',
  });
  deepStrictEqual(problems(index), []);
  deepStrictEqual(get(index, 'f1').knownBy, [
    { id: 'c1', line: 6, column: 5, as: 'knows', strength: 100 },
    {
      id: 'c2', line: 7, column: 11, as: 'mistaken', strength: 80,
      since: { id: 'e1', line: 7, column: 50 }, belief: '以為沒人發現',
    },
    { id: 'c3', line: 8, column: 10, as: 'suspects', strength: 100, belief: '筆跡很眼熟' },
    { id: 'c1', line: 11, column: 11, as: 'can_infer', strength: 0, belief: '信封' },
  ]);
  strictEqual(get(index, 'e1').knownBy, undefined);
});

test('reports each value that cannot be used, and never takes it for knowledge', () => {
  const read = (item: string) => load({ ...PEOPLE, e1: '', f1: 'known_by: [' + item + ']' });
  for (const [item, code, field] of [
    ['{as: knows}', 'field-missing', 'known_by.who'],
    ['{who: 5}', 'field-invalid', 'known_by.who'],
    ['[c1]', 'field-invalid', 'known_by'],
    ['{who: c1, as: guesses}', 'field-invalid', 'known_by.as'],
    ['{who: c1, strength: 101}', 'field-invalid', 'known_by.strength'],
    ['{who: c1, strength: -1}', 'field-invalid', 'known_by.strength'],
    ['{who: c1, strength: 1.5}', 'field-invalid', 'known_by.strength'],
    ['{who: c1, strength: high}', 'field-invalid', 'known_by.strength'],
    ['{who: c1, since: [e1]}', 'field-invalid', 'known_by.since'],
    ['{who: c1, belief: [a]}', 'field-invalid', 'known_by.belief'],
    ['{who: c1, as: mistaken}', 'field-missing', 'known_by.belief'],
  ] as const) {
    const index = read(item);
    deepStrictEqual(problems(index).map((problem) => problem.slice(0, 2)), [[code, field]], item);
    strictEqual(getAwareness(index, get(index, 'f1'), 'c1'), 'unknown', item);
  }
  for (const [item, code, field] of [
    ['c9', 'reference-missing', 'known_by'],
    ['{who: c9}', 'reference-missing', 'known_by'],
    ['{who: c1, since: e9}', 'reference-missing', 'known_by.since'],
    ['{who: c1, since: c2}', 'reference-type-mismatch', 'known_by.since'],
  ] as const) {
    deepStrictEqual(problems(read(item)).map((problem) => problem.slice(0, 2)), [[code, field]], item);
  }
});

test('participants know by themselves, and a record replaces that', () => {
  const index = load({
    ...PEOPLE,
    e1: 'participants: [c1, c2, c1]\nvictim: c3',
    e2: 'participants: [c1, c2]\nknown_by: [c3, {who: c2, strength: 0}]',
    e3: 'participants: [c1]\nknown_by: [{who: c1, strength: 500}]',
  });
  const list = (id: string) => listKnowledge(index, get(index, id))
    .map(({ id: who, strength, source }) => [who, strength, source]);
  deepStrictEqual(list('e1'), [['c1', 100, 'participant'], ['c2', 100, 'participant']]);
  deepStrictEqual(list('e2'),
    [['c1', 100, 'participant'], ['c3', 100, 'record'], ['c2', 0, 'record']]);
  const aware = (id: string) => ['c1', 'c2', 'c3'].map((who) => getAwareness(index, get(index, id), who));
  // Nobody wrote down who else knows, so the victim is not recorded as unaware.
  deepStrictEqual(aware('e1'), ['known', 'known', 'unrecorded']);
  deepStrictEqual(aware('e2'), ['known', 'unknown', 'known']);
  // A record that cannot be read must not fall back to the participant.
  deepStrictEqual(aware('e3'), ['unknown', 'unknown', 'unknown']);
  deepStrictEqual(findInformed(index, get(index, 'e2')).map(({ character }) => character.name),
    ['送信人', '賣燈人', '港務長']);

  const plain = load({ ...PEOPLE, e1: 'participants: [c1]' },
    parseProjectConfig(SOURCE.replace(', knows: true', '')));
  strictEqual(getAwareness(plain, get(plain, 'e1'), 'c1'), 'unrecorded');
  for (const bad of ['knows: 1', 'knows: yes please']) {
    throws(() => parseProjectConfig(SOURCE.replace('knows: true', bad)), ConfigError);
  }
  throws(() => parseProjectConfig(SOURCE.replace('victim: {target: character}',
    'causes: {target: event, knows: true}')), /event\.references\.causes\.knows/);
});

test('a viewpoint gets the text only of what the character truly knows', () => {
  const index = load({
    ...PEOPLE, e1: 'title: 密會\nparticipants: [c1]',
    f1: 'title: 假信\nknown_by: [{who: c1, as: mistaken, belief: 以為是弟弟}]',
    f2: 'title: 燈號\nknown_by: [{who: c1, strength: 1}]',
    f3: 'title: 暗門\nknown_by: [c1, {who: c1, strength: 0}]',
  });
  const task = { ...createTask(), viewpoint: 'c1', pinned: ['f1', 'f3'] };
  const result = buildContext(index, task, { text: '密會、假信、燈號與暗門' });
  deepStrictEqual(result.items.map(({ entry }) => entry.id).sort(), ['c1', 'e1', 'f2']);
  // Pinning does not hand over the truth to someone who is mistaken.
  deepStrictEqual(result.omitted.map(({ entry, cause }) => [entry.id, cause]),
    [['f1', 'not-known'], ['f3', 'not-known']]);
  strictEqual(/假信|原文f1|以為是弟弟/.test(renderContext(result, task, 'zh_tw')), false);
});

test('completes and finds the IDs of characters and events inside a record', () => {
  const index = load({ ...PEOPLE, e1: 'title: 退潮' });
  const accept = (marked: string) => {
    const text = '---\ntype: fact\n' + marked.replace('¦', '') + '\n---\n';
    const result = suggestReferences(text, text.length - 5 - (marked.length - marked.indexOf('¦') - 1), index);
    return result?.items.map(({ insertText }) =>
      (text.slice(0, result.start) + insertText + text.slice(result.end)).slice(15, -5));
  };
  deepStrictEqual(accept('known_by: 送信¦'), ['known_by: [c1]']);
  deepStrictEqual(accept('known_by: [{who: 送信¦}]'), ['known_by: [{who: c1}]']);
  deepStrictEqual(accept('known_by: [{who: c1, since: 退¦}]'), ['known_by: [{who: c1, since: e1}]']);
  deepStrictEqual(accept('known_by: [{who: c1, since: e1}, 港¦]'), ['known_by: [{who: c1, since: e1}, c2]']);
  deepStrictEqual(accept('known_by:\n  - who: c1\n    since: 退¦'), ['known_by:\n  - who: c1\n    since: e1']);
  deepStrictEqual(accept('known_by:\n  - who: c1\n    since: e1\n  - 港¦'),
    ['known_by:\n  - who: c1\n    since: e1\n  - c2']);
  strictEqual(accept('known_by: [{who: c1, as: 送¦}]'), undefined);
  strictEqual(accept('known_by: [{who: c1, belief: 退¦}]'), undefined);

  const text = '---\ntype: fact\nknown_by: [{who: c1, as: knows, since: e1}, c2]\n---\n';
  const at = (word: string) => findIdAt(text, text.indexOf(word) + 1, index);
  deepStrictEqual(['c1', 'e1', 'c2'].map((id) => [at(id)?.id, at(id)?.target]),
    [['c1', 'character'], ['e1', 'event'], ['c2', 'character']]);
  strictEqual(at('knows'), undefined);
});

test('the event of a record is listed as an effect, but knowing is no relation', () => {
  const index = load({ ...PEOPLE, e1: '', f1: 'known_by: [{who: c1, since: e1}]' });
  deepStrictEqual(findImpact(index, get(index, 'e1'), 1).map((layer) => layer.map(({ entry, places }) =>
    [entry.id, places.map(({ field, line }) => [field, line])])), [[['f1', [['known_by.since', 5]]]]]);
  deepStrictEqual(findImpact(index, get(index, 'c1'), 9), []);
  for (const id of ['e1', 'c1', 'f1']) {
    deepStrictEqual(findRelatedEntries(index, get(index, id)), [], id);
  }
});
