import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { describeAttitude } from '../../src/context/number-text';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { suggestFields } from '../../src/core/field-suggestions';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findIdAt, suggestReferences } from '../../src/core/reference-lookup';
import { findRelatedEntries } from '../../src/core/related-entries';
import { findImpact } from '../../src/narrative/impact';
import { listCharacterNumbers } from '../../src/narrative/numbers';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline } from '../../src/narrative/story-position';

const SOURCE = `schema_version: 1
project_id: numbers
language: zh_tw
name_field: title
search_fields: [title_en]
types:
  character: {label: 角色, prefix: chr, directory: characters, attitudes: {affection: {label: 好感度, min: 0, max: 100}, respect: {label: 尊敬}}}
  event: {label: 事件, prefix: evt, directory: events, references: {after: {target: event, many: true, story_order: true}}}
  relationship: {label: 關係, prefix: rel, directory: relationships, references: {from: {target: character}, to: {target: character}, event: {target: event, valid_from: true}}, shared_values: {bond: {label: 羈絆, min: 0}}}
`;
const CONFIG = parseProjectConfig(SOURCE);
const TYPES: Record<string, string> = { c: 'character', e: 'event', r: 'relationship' };

function load(files: Record<string, string>, config = CONFIG): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({
      path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\nstatus: spec\n${fields}\n---\n\n原文${id}\n`,
    }, config)));
}
const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const problems = (index: ProjectIndex) => [...index.problems, ...checkStory(index)]
  .flatMap(({ path, diagnostics }) => diagnostics.map(({ code, field }) => [path, code, field]));
// e4 follows e1 on another branch, so nothing says whether it comes before e2 or e3.
const STORY = {
  c1: 'title: 送信人', c2: 'title: 港務長', c3: 'title: 賣燈人',
  e1: 'title: 初次送信', e2: 'title: 起霧\nafter: [e1]', e3: 'title: 查信\nafter: [e2]',
  e4: 'title: 點燈\nafter: [e1]',
};
const attitude = (...items: string[]) =>
  'title: 送信人\nattitudes:\n' + items.map((item) => '  - {' + item + '}').join('\n');
const CHANGING = 'to: c2, affection: [{value: 50}, {value: 20, since: e2}, {value: 5, since: e3}], respect: 80';
const bond = (value: string, rest = 'from: c1\nto: c2') => `title: 舊識\n${rest}\nbond: ${value}`;

test('numbers are declared in the configuration, and mistakes are named', () => {
  const [character, , relationship] = CONFIG.types;
  deepStrictEqual(character!.attitudes, [
    { key: 'affection', label: '好感度', min: 0, max: 100 }, { key: 'respect', label: '尊敬' },
  ]);
  deepStrictEqual(relationship!.sharedValues, [{ key: 'bond', label: '羈絆', min: 0 }]);
  const reject = (from: string, to: string, field: string) =>
    throws(() => parseProjectConfig(SOURCE.replace(from, to)), new ConfigError(field), field);
  reject('affection: {label: 好感度, min', 'affection: {min', 'character.attitudes.affection.label');
  reject('min: 0, max: 100', 'min: 5, max: 1', 'character.attitudes.affection.max');
  reject('min: 0, max', 'min: low, max', 'character.attitudes.affection.min');
  reject('respect:', 'to:', 'character.attitudes.to');
  for (const name of ['from', 'status', 'kind', 'mutual', 'title', 'title_en']) {
    reject('bond:', name + ':', 'relationship.shared_values.' + name);
  }
  reject('directory: events,', 'directory: events, attitudes: {},', 'event.attitudes');
  reject('directory: events,', 'directory: events, shared_values: {},', 'event.shared_values');
  reject('search_fields: [title_en]', 'search_fields: [attitudes]', 'character.attitudes');
});

test('reports every number that cannot be used or contradicts another', () => {
  const read = (item: string) => problems(load({ ...STORY, c1: attitude(item) }));
  deepStrictEqual(read(CHANGING), []);
  for (const [item, code, field] of [
    ['affection: 5', 'field-missing', 'attitudes.to'],
    ['to: 5', 'field-invalid', 'attitudes.to'],
    ['to: c9', 'reference-missing', 'attitudes.to'],
    ['to: e1', 'reference-type-mismatch', 'attitudes.to'],
    ['to: c2, affection: 101', 'number-out-of-range', 'attitudes.affection'],
    ['to: c2, affection: -1', 'number-out-of-range', 'attitudes.affection'],
    ['to: c2, affection: high', 'field-invalid', 'attitudes.affection'],
    ['to: c2, affection: [50]', 'field-invalid', 'attitudes.affection'],
    ['to: c2, affection: [{since: e1}]', 'field-invalid', 'attitudes.affection'],
    ['to: c2, affection: [{value: 1}, {value: 2}]', 'initial-number-repeated', 'attitudes.affection'],
    ['to: c2, affection: [{value: 1, since: e9}]', 'reference-missing', 'attitudes.affection.since'],
    ['to: c2, affection: [{value: 1, since: c3}]', 'reference-type-mismatch', 'attitudes.affection.since'],
    ['to: c2, affection: [{value: 1, since: [e1]}]', 'field-invalid', 'attitudes.affection.since'],
    ['to: c2, afection: 5', 'number-undeclared', 'attitudes.afection'],
  ] as const) {
    deepStrictEqual(read(item), [['c1', code, field]], item);
  }
  // A number without limits, an empty field and the author's own remark are fine.
  deepStrictEqual(read('to: c2, respect: -300.5, affection: , note: 偶爾見面'), []);
  deepStrictEqual(problems(load({ ...STORY, c1: attitude('to: c2, affection: 1', 'to: c2, respect: 2') })),
    [['c1', 'attitude-repeated', 'attitudes.to']]);
  // Both files hear of it, whichever end comes first.
  deepStrictEqual(problems(load({ ...STORY, r1: bond('7'), r2: bond('8', 'from: c2\nto: c1'), r3: bond('-1', 'from: c1\nto: c3') })), [
    ['r3', 'number-out-of-range', 'bond'], ['r1', 'shared-number-repeated', 'bond'],
    ['r2', 'shared-number-repeated', 'bond'],
  ]);
  // A project that declares no numbers can use the same key in its own way.
  const plain = parseProjectConfig(SOURCE.replace(/, attitudes: \{.*\}\}\}/, '}'));
  deepStrictEqual(problems(load({ ...STORY, c1: 'attitudes: 溫和' }, plain)), []);
});

test('the number at the story position is the latest one before it', () => {
  const index = load({
    ...STORY, c1: attitude(CHANGING, 'to: c3, affection: [{value: 9, since: e3}, {value: 7, since: e4}]'),
    c2: 'title: 港務長\nattitudes: [{to: c1, affection: 90}]',
    r1: bond('[{value: 10}, {value: 70, since: e3}]'), r2: bond('4', 'from: c3\nto: c1\nevent: e3'),
  });
  const read = (id: string, position?: string, side: 'before' | 'at' = 'at') =>
    listCharacterNumbers(index, get(index, id),
      position === undefined ? undefined : createTimeline(index, get(index, position), side))
      .map(({ other, direction, field, value }) => [other.id, direction, field.key, value]);
  // Without a position, the last one in the list counts.
  deepStrictEqual(read('c1'), [
    ['c2', 'from', 'affection', 5], ['c2', 'from', 'respect', 80], ['c2', 'to', 'affection', 90],
    ['c2', 'both', 'bond', 70], ['c3', 'from', 'affection', 7], ['c3', 'both', 'bond', 4],
  ]);
  const affection = (...at: Parameters<typeof read>) => read(...at)
    .filter(([other, direction, key]) => direction === 'from' && key === 'affection')
    .map(([other, , , value]) => [other, value]);
  // Nothing recorded so far is not the same as zero, so c3 is missing.
  deepStrictEqual(read('c1', 'e1'), [
    ['c2', 'from', 'affection', 50], ['c2', 'from', 'respect', 80],
    ['c2', 'to', 'affection', 90], ['c2', 'both', 'bond', 10],
  ]);
  deepStrictEqual(affection('c1', 'e2'), [['c2', 20], ['c3', undefined]]);
  deepStrictEqual(affection('c1', 'e2', 'before'), [['c2', 50], ['c3', undefined]]);
  deepStrictEqual(affection('c1', 'e3'), [['c2', 5], ['c3', undefined]]);
  // The other end sees the same shared number.
  deepStrictEqual(read('c2', 'e3'), [
    ['c1', 'from', 'affection', 90], ['c1', 'to', 'affection', 5], ['c1', 'to', 'respect', 80],
    ['c1', 'both', 'bond', 70],
  ]);
  const twice = load({ ...STORY, c1: attitude('to: c2, affection: 1', 'to: c2, affection: 2'), r1: bond('7'), r2: bond('7') });
  deepStrictEqual(listCharacterNumbers(twice, get(twice, 'c1')).map(({ value, isRepeated }) => [value, isRepeated]),
    [[undefined, true], [undefined, true], [undefined, true]]);
});

function run(files: Record<string, string>, change: Partial<ContextTask> = {}) {
  const index = load(files);
  const task = { ...createTask(), pinned: ['c1', 'c2'], ...change };
  const result = buildContext(index, task, { text: '' });
  const output = renderContext(result, task, 'zh_tw');
  const lines = output.split('\n').filter((line) => line.includes(' → '));
  // Only what characters make of each other is a list. Relations have a line of their own.
  return { result, output, lines, attitudes: lines.filter((line) => line.startsWith('- ')) };
}

test('the background gives numbers with their range, and only those that may be known', () => {
  const files = {
    ...STORY, c1: attitude(CHANGING), c2: 'title: 港務長\nattitudes: [{to: c1, affection: 90}]',
    r1: bond('[{value: 10}, {value: 70, since: e3}]'), r2: 'title: 師徒\nkind: 師徒\nfrom: c1\nto: c2',
  };
  const own = '- 送信人 → 港務長，好感度 20（0～100），尊敬 80';
  deepStrictEqual(run(files, { position: 'e2' }).attitudes.sort(), [own, '- 港務長 → 送信人，好感度 90（0～100）'].sort());
  // Several relations of the two change nothing about the number.
  const pinned = ['c1', 'c2', 'r1', 'r2'];
  const all = run(files, { position: 'e3', pinned });
  strictEqual(all.output.split('好感度 5（0～100）').length, 2);
  ok(all.lines.includes('送信人 → 港務長（先後未定），羈絆 70（至少 0）'));
  deepStrictEqual(run(files, { position: 'e3', pinned }).result, all.result);
  // What others feel is not known to the viewpoint character. A missing record hides no name.
  deepStrictEqual(run(files, { position: 'e2', viewpoint: 'c1' }).attitudes, [own]);
  // Nobody asked about the other one.
  deepStrictEqual(run(files, { position: 'e2', pinned: ['c1'], excluded: ['r1', 'r2'] }).attitudes, []);
  deepStrictEqual(run(files, { position: 'e2', excluded: ['c2'] }).attitudes, []);
  const secret = run({ ...files, c2: 'title: 港務長\nexternal_use: forbidden' }, { pinned });
  strictEqual(/港務長|好感度|羈絆/.test(secret.output), false);
  const unknown = run({ ...files, c2: 'title: 港務長\nknown_by: [c3]' }, { viewpoint: 'c1' });
  strictEqual(/港務長|好感度/.test(unknown.output), false);
  // An order that is not decided is said openly.
  deepStrictEqual(run({ ...STORY, c1: attitude('to: c2, affection: [{value: 9, since: e4}]') }, { position: 'e2' }).lines,
    ['- 送信人 → 港務長，好感度未定']);
  // The lines count for the space, like everything that is handed over.
  const plain = run({ ...files, c1: STORY.c1 }, { position: 'e2' }).result.tokens.background;
  ok(run(files, { position: 'e2' }).result.tokens.background > plain);
  strictEqual(describeAttitude('Mara', 'Ivo', [
    { field: { key: 'a', label: 'affection', min: -5, max: 5 }, value: 0 },
    { field: { key: 'b', label: 'respect', max: 9 }, value: 3 }, { field: { key: 'c', label: 'trust' } },
  ], 'en'), 'Mara → Ivo, affection 0 (-5 to 5), respect 3 (at most 9), trust undecided');
});

test('IDs inside numbers are completed and tracked, but are no relation', () => {
  const index = load({ ...STORY, c1: attitude(CHANGING), r1: bond('[{value: 1, since: e2}]') });
  // The mark ¦ shows the cursor.
  const suggest = (marked: string) => suggestReferences(marked.replace('¦', ''), marked.indexOf('¦'), index)
    ?.items.map(({ insertText }) => insertText);
  const head = '---\ntype: character\nattitudes:\n';
  deepStrictEqual(suggest(head + '  - to: 港¦\n---\n'), ['c2']);
  deepStrictEqual(suggest(head + '  - to: c2\n    affection:\n      - {value: 1, since: 起¦}\n---\n'), ['e2']);
  strictEqual(suggest(head + '  - to: c2\n    affection: ¦\n---\n'), undefined);
  deepStrictEqual(suggest('---\ntype: relationship\nbond:\n  - {value: 1, since: 起¦}\n---\n'), ['e2']);
  const text = head + '  - to: c2\n---\n';
  strictEqual(findIdAt(text, text.indexOf('c2') + 1, index)?.id, 'c2');
  const fields = (type: string) => suggestFields('---\ntype: ' + type + '\n\n---\n', 11 + type.length, index)
    ?.items.map(({ field }) => field) ?? [];
  ok(fields('character').includes('attitudes') && !fields('event').includes('attitudes'));
  ok(fields('relationship').includes('bond'));

  // Moving the event changes when the number applies.
  deepStrictEqual(findImpact(index, get(index, 'e2'), 1)[0]!
    .filter(({ entry }) => entry.type !== 'event')
    .map(({ entry, places }) => [entry.id, places.map(({ field }) => field)]),
  [['c1', ['attitudes.affection.since']], ['r1', ['bond.since']]]);
  deepStrictEqual(findRelatedEntries(index, get(index, 'c1')).map(({ entry }) => entry.id), ['r1']);
});
