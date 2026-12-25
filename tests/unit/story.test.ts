import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findIdAt, suggestReferences } from '../../src/core/reference-lookup';
import { findImpact } from '../../src/narrative/impact';
import { findReadings } from '../../src/narrative/reading-order';
import { checkRequirements, findAppearances, findFirstReveals } from '../../src/narrative/scenes';
import { checkStory } from '../../src/narrative/story-check';
import { findStoryOrder } from '../../src/narrative/story-order';
import { describeStoryline } from '../../src/narrative/storylines';

const SOURCE = `schema_version: 1
project_id: story
language: zh_tw
name_field: title
types:
  list:
    label: 清單
    prefix: lst
    directory: notes
    references: {chapters: {target: chapter, many: true, reading_order: true}}
  chapter:
    label: 篇章
    prefix: chp
    directory: notes
    references: {after: {target: chapter, many: true, story_order: true}}
  event:
    label: 事件
    prefix: evt
    directory: notes
    references:
      after: {target: event, many: true, story_order: true}
      after_earlier_cycle: {target: event, many: true}
  fact: {label: 事實, prefix: fct, directory: notes}
  storyline: {label: 劇情線, prefix: stl, directory: notes}
  card:
    label: 卡片
    prefix: crd
    directory: notes
    references: {plants: {target: storyline, many: true}}
`;
const CONFIG = parseProjectConfig(SOURCE);
const TYPES: Record<string, string> =
  { l: 'list', c: 'chapter', e: 'event', f: 'fact', s: 'storyline', k: 'card' };

/** The first letter of an ID gives its type. Values are the fields and the text. */
function load(files: Record<string, string | [string, string]>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([id, content]) => {
    const [fields, body] = typeof content === 'string' ? [content, ''] : content;
    return parseEntryFile({
      path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\n${fields}\n---\n${body}\n`,
    }, CONFIG);
  }));
}

const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id);
const codes = (index: ProjectIndex) => [...index.problems, ...checkStory(index)]
  .flatMap(({ path, diagnostics }) => diagnostics.map(({ code }) => path + ' ' + code));

/** Chapters that readers have certainly, maybe and not yet read, for each list. */
function seen(index: ProjectIndex, id: string): string[] {
  const others = index.entries.filter(({ story }) => story).filter((entry) => entry.id !== id);
  return findReadings(index, get(index, id)).map(({ getSeen }) =>
    (['always', 'maybe', 'never'] as const).map((state) =>
      ids(others.filter((chapter) => getSeen(chapter) === state)).join('')).join('|'));
}

test('order fields only accept entries of their own type, and lists for reading', () => {
  const change = (from: string, to: string) => () =>
    parseProjectConfig(SOURCE.replace(from, to));
  throws(change('after: {target: chapter', 'after: {target: event'), /story_order/);
  throws(change('many: true, reading_order', 'reading_order'), /reading_order/);
  throws(change('reading_order: true', 'reading_order: 1'), /reading_order/);
  throws(change('{after: {target: chapter, many: true, story_order: true}}',
    '{requires: {target: fact, many: true}}'), /chapter\.references\.requires/);
});

test('the story order follows indirect statements and keeps the rest undecided', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: '', c1: '', e5: 'after: [e1]',
  });
  const { earlier, later, undecided } = findStoryOrder(index, get(index, 'e2'));
  deepStrictEqual([ids(earlier), ids(later), ids(undecided)], [['e1'], ['e3'], ['e4', 'e5']]);
  deepStrictEqual(ids(findStoryOrder(index, get(index, 'e3')).earlier), ['e2', 'e1']);
  deepStrictEqual(codes(index), []);
  // A prequel only names itself. No other file changes.
  const more = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e0: '', e9: 'after: [e1]\nbefore: x',
  });
  deepStrictEqual(ids(findStoryOrder(more, get(more, 'e9')).undecided), ['e0', 'e2', 'e3']);
});

test('circles in the story order are reported with their path, other fields may form them', () => {
  const index = load({
    e1: 'after: [e3]', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e3]', e5: 'after: [e5]',
    e6: 'after_earlier_cycle: [e6]',
  });
  const problems = checkStory(index).flatMap(({ path, diagnostics }) =>
    diagnostics.map(({ code, names, line, related }) =>
      [path, code, names!.join(' '), line, related!.map((place) => place.path).join('')]));
  deepStrictEqual(problems, [
    ['e1', 'story-order-cycle', 'e1 e3 e2 e1', 4, 'e3e2'],
    ['e5', 'story-order-cycle', 'e5 e5', 4, ''],
  ]);
  const { earlier, later, undecided } = findStoryOrder(index, get(index, 'e1'));
  deepStrictEqual([ids(earlier), ids(later)], [[], ['e4']]);
  strictEqual(ids(undecided).includes('e2'), true);
});

test('a circle through a long story is found quickly', () => {
  const count = 10000;
  const index = load(Object.fromEntries(Array.from({ length: count }, (_, position) =>
    ['e' + position, position ? `after: [e${position - 1}]` : 'after: [e' + (count - 1) + ']'])));
  const start = performance.now();
  const [problem] = checkStory(index);
  strictEqual(problem!.diagnostics[0]!.names!.length, count + 1);
  strictEqual(performance.now() - start < 5000, true);
});

test('one list is read from first to last, and several lists in any order', () => {
  const novel = load({ l1: 'chapters: [c3, c1, c2]', c1: '', c2: '', c3: '' });
  deepStrictEqual(['c3', 'c1', 'c2'].map((id) => seen(novel, id)), [['||c1c2'], ['c3||c2'], ['c1c3||']]);
  const game = load({
    l1: 'chapters: [c1, c2]', l2: 'chapters: [c3, c4]', c1: '', c2: '', c3: '', c4: '', c5: '',
  });
  deepStrictEqual(seen(game, 'c2'), ['c1|c3c4c5|']);
  deepStrictEqual(seen(game, 'c5'), ['|c1c2c3c4|']);
  // A chapter in two lists is calculated for each of them.
  const both = load({ l1: 'chapters: [c1, c3]', l2: 'chapters: [c2, c3]', c1: '', c2: '', c3: '', c4: 'unlock: [c3]' });
  deepStrictEqual(seen(both, 'c3'), ['c1|c2|c4', 'c2|c1|c4']);
  deepStrictEqual(seen(both, 'c4'), ['c3|c1c2|']);
});

test('conditions count what every choice leads through', () => {
  const index = load({
    l1: 'chapters: [c1, c2]', l2: 'chapters: [c1x, c3]', c1: '', c2: '', c1x: 'unlock: [c1]', c3: '',
    // Both options lead through c1, so it is certain without being named.
    c4: 'unlock: [{any: [c2, c3]}]',
    c5: 'unlock: [{any: [c2, c3, c6], count: 2}]', c6: '',
    c7: 'unlock:\n  - c2\n  - {any: [c3, c6], count: 2}',
    // One option waits for c8 itself, so readers must take the other one.
    c8: 'unlock: [{any: [c9, c6]}]', c9: 'unlock: [c8]',
  });
  deepStrictEqual(seen(index, 'c4'), ['c1|c1xc2c3c5c6c7c8c9|']);
  deepStrictEqual(seen(index, 'c5')[0]!.split('|')[0], 'c1');
  deepStrictEqual(seen(index, 'c7')[0]!.split('|')[0], 'c1c1xc2c3c6');
  deepStrictEqual(seen(index, 'c8'), ['c6|c1c1xc2c3c4c5c7|c9']);
  deepStrictEqual(codes(index), []);
});

test('chapters that wait for each other are reported once', () => {
  const index = load({
    l1: 'chapters: [c1, c2]', c1: 'unlock: [c2]', c2: '', c3: 'unlock: [c1]', c4: 'unlock: [c4]',
  });
  deepStrictEqual(codes(index), ['c1 unlock-cycle', 'c4 unlock-cycle']);
  deepStrictEqual(checkStory(index)[0]!.diagnostics[0]!.names, ['c1', 'c2', 'c1']);
  deepStrictEqual(findReadings(index, get(index, 'c3')), []);
  // A missing chapter has its own message and blocks nothing.
  const missing = load({ l1: 'chapters: [c1, c2]', c1: '', c2: 'unlock: [{any: [c1, cx], count: 2}]' });
  deepStrictEqual(codes(missing), ['c2 reference-missing']);
  deepStrictEqual(seen(missing, 'c2'), ['c1||']);
});

test('scenes keep the order of the list and are compared with the text', () => {
  const scenes = 'scenes:\n  - {heading: 乙, events: [e1]}\n  - {heading: 甲, mentions: [e1]}\n' +
    '  - {events: [e2], reveals: [f1, 他認得她], place: evt_000000000001}\n  - heading: 丙\n  - heading: 丁';
  const index = load({
    l1: 'chapters: [c1]', c1: [scenes, '# c1\n## 甲\n## 乙\n## 丁\n## 丁'], e1: '', e2: '', f1: '',
  });
  deepStrictEqual(codes(index), [
    'c1 field-id-unresolved', 'c1 scene-order-differs', 'c1 scene-heading-missing',
    'c1 scene-heading-repeated',
  ]);
  deepStrictEqual(findAppearances(index, get(index, 'e1')).map(({ scene, position, list }) =>
    [scene.heading!.text, position, list]), [['乙', 0, 'events'], ['甲', 1, 'mentions']]);
  deepStrictEqual(findImpact(index, get(index, 'e2'), 1)[0]![0]!.places.map(({ field, scene }) =>
    [field, scene]), [['scenes.events', '#3']]);
  // Authors can add fields of their own. Their IDs still count as undeclared references.
  deepStrictEqual(get(index, 'c1').undeclared.map(({ field }) => field), ['scenes.place']);
});

test('IDs in scenes and conditions are checked', () => {
  const index = load({
    l1: 'chapters: [c1]', f1: '', e1: '',
    c1: 'scenes:\n  - {events: [f1, ex], reveals: [fct_00000000000x]}\n  - text\n' +
      'unlock: [e1, {any: [c1], count: 3}, 5]\nrequires: [一句話]',
  });
  deepStrictEqual(codes(index).sort(), [
    'c1 field-invalid', 'c1 field-invalid', 'c1 field-invalid', 'c1 reference-missing',
    'c1 reference-missing', 'c1 reference-type-mismatch', 'c1 reference-type-mismatch',
  ]);
});

test('other types may use the same field names in their own way', () => {
  const index = load({
    k1: 'scenes: 3\nunlock: {level: 5}\nrequires: something\nunlock_note: [1]',
    s1: 'clues:\n  - {hint: 燈, keeper: k1}\nprogress: 50%',
  });
  deepStrictEqual(codes(index), []);
  strictEqual(get(index, 'k1').story, undefined);
  // Without a reading order, even chapters keep their own fields.
  const config = parseProjectConfig(SOURCE.replace(', reading_order: true', ''));
  const { entry, diagnostics } = parseEntryFile(
    { path: 'c', text: '---\nid: c\ntype: chapter\nscenes: 3\n---\n' }, config);
  deepStrictEqual([entry!.story, diagnostics], [undefined, []]);
});

test('requirements need a scene that readers have certainly seen', () => {
  const files = {
    l1: 'chapters: [c1]', l2: 'chapters: [c2, c3]', e1: '', e2: '', f1: '', f2: '',
    c1: 'scenes: [{events: [e1]}]',
    c2: 'scenes: [{reveals: [f1]}, {scope: 女版, reveals: [f2]}, {mentions: [e2]}]',
  };
  const index = load({ ...files, c3: 'requires: [e1, f1, f2, e2, 他是誰]' });
  deepStrictEqual(checkRequirements(index, get(index, 'c3')).map(({ text, isCertain, shown }) =>
    [text, isCertain, shown.map((place) => place.seen).join()]), [
    ['e1', false, 'maybe'], ['f1', true, 'always'], ['f2', false, 'maybe'], ['e2', false, ''],
    ['他是誰', false, ''],
  ]);
  deepStrictEqual(codes(index), [
    'c3 requirement-uncertain', 'c3 requirement-uncertain', 'c3 requirement-unpresented',
  ]);
  deepStrictEqual(codes(load({ ...files, c3: 'requires: [e1]\nunlock: [c1]' })), []);
});

test('storylines join the clues of both sides and report gaps', () => {
  const describe = (files: Record<string, string | [string, string]>) => {
    const index = load(files);
    const { clues, issues } = describeStoryline(index, get(index, 's1'));
    return [clues.map(({ entry, role, position }) => [entry.id, role, position ?? '-'].join(' ')), issues];
  };
  const lists = { l1: 'chapters: [c1, c2]' };
  const plant = { c1: 'scenes: [{heading: 甲, plants: [s1]}]' };
  deepStrictEqual(describe({ ...lists, ...plant, c2: '', s1: '' }), [['c1 plants 0'], ['unresolved']]);
  deepStrictEqual(describe({ ...lists, ...plant, c2: 'scenes: [{pays_off: [s1]}]', s1: '' }),
    [['c1 plants 0', 'c2 pays_off 0'], []]);
  deepStrictEqual(describe({ ...lists, c1: '', c2: 'scenes: [{pays_off: [s1]}]', s1: '' }),
    [['c2 pays_off 0'], ['unplanted']]);
  deepStrictEqual(describe({ ...lists, c1: 'scenes: [{pays_off: [s1]}, {hints: [s1]}]', c2: '', s1: '' }),
    [['c1 pays_off 0', 'c1 hints 1'], ['early']]);
  // A card can be found at any time, so it does not guarantee anything.
  deepStrictEqual(describe({ ...lists, c1: '', c2: 'scenes: [{pays_off: [s1]}]', s1: '', k1: 'plants: [s1]' })[1],
    ['early']);
  for (const progress of ['open', 'dropped']) {
    deepStrictEqual(describe({ ...lists, ...plant, c2: '', s1: 'progress: ' + progress })[1], []);
  }
  // A place named on both sides counts once.
  deepStrictEqual(describe({
    ...lists, ...plant, c2: 'scenes: [{heading: 乙}]',
    s1: 'clues:\n  - {in: c1, heading: 甲, role: plants}\n  - {in: c2, heading: 乙, role: pays_off}',
  }), [['c1 plants 0', 'c2 pays_off 0'], []]);
  deepStrictEqual(codes(load({
    ...lists, c1: '', c2: '',
    s1: 'clues:\n  - {in: c1, heading: 丙, role: plants}\n  - {in: cx, role: plants}\n  - {in: c1, role: x}',
  })).sort(), ['s1 clue-scene-missing', 's1 field-invalid', 's1 reference-missing', 's1 storyline-unresolved']);
});

test('reveals list every first place, and the background only warns about later ones', () => {
  const reveal = (id: string) => `scenes: [{reveals: [${id}]}]`;
  const index = load({
    l1: 'chapters: [c1, c2, c3]', l2: 'chapters: [c4]', f1: '', f2: '', f3: 'external_use: forbidden',
    c1: '', c2: reveal('f1, f2, f3'), c3: reveal('f1'), c4: reveal('f2'),
  });
  const first = (id: string) => ids(findFirstReveals(index, get(index, id)).map(({ chapter }) => chapter));
  deepStrictEqual([first('f1'), first('f2')], [['c2'], ['c2', 'c4']]);
  const run = (position?: string, currentPath?: string) => {
    const task = { ...createTask('new-chapter'), pinned: ['f1', 'f2', 'f3'], ...(position ? { position } : {}) };
    const { items, omitted } = buildContext(index, task, { text: '', ...(currentPath ? { currentPath } : {}) });
    return {
      later: ids(items.filter(({ notices }) => notices.includes('revealed-later')).map(({ entry }) => entry)),
      facts: ids(items.map(({ entry }) => entry)).filter((id) => id.startsWith('f')).sort(),
      omitted: ids(omitted.map(({ entry }) => entry)).filter((id) => id.startsWith('f')),
    };
  };
  // f2 can be learned elsewhere before c1, so nothing is certain about it.
  deepStrictEqual(run('c1'), { later: ['f1'], facts: ['f1', 'f2'], omitted: ['f3'] });
  deepStrictEqual(run(undefined, 'c1').later, ['f1']);
  deepStrictEqual(run('c3').later, []);
  deepStrictEqual(run(), { later: [], facts: ['f1', 'f2'], omitted: ['f3'] });
});

test('IDs inside scenes and conditions are completed by their type', () => {
  const index = load({ l1: 'chapters: [c1]', c1: '', e1: '', f1: '', s1: '' });
  const suggest = (fields: string, type = 'chapter') => {
    const text = `---\nid: c9\ntype: ${type}\n${fields}`;
    const offset = text.indexOf('^');
    const result = suggestReferences(text.replace('^', '') + '\n---\n', offset, index);
    return result?.items.map(({ insertText }) => insertText).join(' ');
  };
  strictEqual(suggest('scenes:\n  - heading: 甲\n    events: ^'), '[e1]');
  strictEqual(suggest('scenes:\n  - heading: 甲\n    events: [e1, ^]'), 'e1');
  strictEqual(suggest('scenes:\n  - plants:\n      - ^'), 's1');
  strictEqual(suggest('scenes:\n  - {heading: 甲, pays_off: [^]}'), 's1');
  strictEqual(suggest('scenes:\n  - heading: ^'), undefined);
  strictEqual(suggest('unlock:\n  - ^'), 'c1');
  strictEqual(suggest('unlock:\n  - {any: [c1], count: 1}\n  - ^'), 'c1');
  strictEqual(suggest('unlock:\n  - any:\n      - ^'), 'c1');
  strictEqual(suggest('requires: [^]')!.split(' ').length, 5);
  strictEqual(suggest('scenes:\n  - events: [^]', 'card'), undefined);
  strictEqual(suggest('clues:\n  - in: ^', 'storyline')!.split(' ').length, 5);
  const text = '---\nid: c9\ntype: chapter\nscenes:\n  - events: [e1]\n---\n';
  deepStrictEqual(findIdAt(text, text.indexOf('e1') + 1, index)?.target, 'event');
});
