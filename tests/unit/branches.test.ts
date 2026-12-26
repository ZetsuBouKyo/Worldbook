import { deepStrictEqual, doesNotMatch, match, ok, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { layOutGroup } from '../../src/editor/timeline-layout';
import { buildEventTimeline } from '../../src/narrative/event-timeline';
import { getAwareness } from '../../src/narrative/knowledge';
import { listCharacterNumbers } from '../../src/narrative/numbers';
import { buildRelationGraph } from '../../src/narrative/relation-graph';
import { getRelationState } from '../../src/narrative/relation-state';
import { checkRequirements } from '../../src/narrative/scenes';
import { checkStory } from '../../src/narrative/story-check';
import { findStoryOrder } from '../../src/narrative/story-order';
import { createTimeline } from '../../src/narrative/story-position';

const CONFIG = `schema_version: 1
project_id: branches
language: zh_tw
name_field: name
types:
  character: {label: 角色, prefix: chr, directory: characters, attitudes: {trust: {label: 信任}}}
  event:
    label: 事件
    prefix: evt
    directory: events
    references:
      after: {target: event, many: true, story_order: true}
      branches: {target: event, many: true, exclusive: true}
  fact:
    {label: 事實, prefix: fct, directory: facts, references: {event: {target: event, valid_from: true}}}
  relationship:
    label: 關係
    prefix: rel
    directory: relations
    references:
      from: {target: character}
      to: {target: character}
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
  chapter: {label: 篇章, prefix: chp, directory: chapters}
  route:
    {label: 路線, prefix: rut, directory: routes, references: {chapters: {target: chapter, many: true, reading_order: true}}}
`;

const TYPES: Record<string, string> = {
  c: 'character', e: 'event', f: 'fact', r: 'relationship', h: 'chapter', l: 'route',
};

function build(files: Record<string, string>): ProjectIndex {
  const config = parseProjectConfig(CONFIG);
  return buildProjectIndex('root', config, Object.entries(files).map(([id, text]) => parseEntryFile({
    path: id + '.md',
    text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\nstatus: spec\nexternal_use: allowed\n${text}\n---\n`,
  }, config)));
}

const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id).sort().join(' ');
const codes = (index: ProjectIndex) => [...index.problems, ...checkStory(index)]
  .flatMap(({ path, diagnostics }) => diagnostics.map(({ code }) => path + ' ' + code)).sort();

/** Lines such as `earlier: e1 e2`, without empty ones. */
function order(index: ProjectIndex, id: string): string[] {
  return Object.entries(findStoryOrder(index, get(index, id)))
    .flatMap(([name, entries]) => entries.length ? [name + ': ' + ids(entries)] : []).sort();
}

/** A day that divides into two lines, one of which divides again, and a common end. */
const STORY = {
  e0: '', e1: 'after: [e0]\nbranches: [eA, eB]',
  eA: '', eA2: 'after: [eA]\nbranches: [eAx, eAy]', eAx: '', eAy: '',
  eB: '', eB2: 'after: [eB]',
  eEnd: 'after: [eA2, eB2]', eLast: 'after: [eEnd]', eSide: 'after: [e0]',
};

test('declare entries that exclude each other', () => {
  strictEqual(parseProjectConfig(CONFIG).types[1]!.references[1]!.isExclusive, true);
  const reject = (from: string, to: string, reason: string) => throws(
    () => parseProjectConfig(CONFIG.replace(from, to)),
    (error) => error instanceof ConfigError && error.reason === reason);
  const line = 'branches: {target: event, many: true, exclusive: true}';
  reject(line, 'branches: {target: event, exclusive: true}', 'needs-many');
  reject(line, 'branches: {target: fact, many: true, exclusive: true}', 'target-same-type');
  reject(line, 'branches: {target: event, many: true, exclusive: true, story_order: true}', 'both-orders');
  reject('after: {target: event, many: true, story_order: true}', 'after: {target: event, many: true}',
    'target-without-order');
  deepStrictEqual(codes(build({ e1: 'branches: [e2]', e2: '', e3: 'branches: [e4, e5]', e4: '',
    e5: 'after: [e6]', e6: 'after: [e4]', e7: 'branches: [e8, e9]', e8: '', e9: '' })),
  ['e1.md branches-too-few', 'e3.md branches-in-line']);
});

test('derive to which line of the story an event belongs', () => {
  const index = build(STORY);
  deepStrictEqual(codes(index), []);
  // Before the story divides, everything on one line only may happen. The common end is certain.
  deepStrictEqual(order(index, 'e1'), [
    'earlier: e0', 'later: eEnd eLast', 'possible: eA eA2 eAx eAy eB eB2', 'undecided: eSide']);
  deepStrictEqual(order(index, 'eA'), [
    'earlier: e0 e1', 'excluded: eB eB2', 'later: eA2 eEnd eLast', 'possible: eAx eAy',
    'undecided: eSide']);
  deepStrictEqual(order(index, 'eAx'), [
    'earlier: e0 e1 eA eA2', 'excluded: eAy eB eB2', 'undecided: eEnd eLast eSide']);
  deepStrictEqual(order(index, 'eB2'), [
    'earlier: e0 e1 eB', 'excluded: eA eA2 eAx eAy', 'later: eEnd eLast', 'undecided: eSide']);
  // After both lines have met, nobody can say which one was taken.
  deepStrictEqual(order(index, 'eEnd'), [
    'earlier: e0 e1', 'later: eLast', 'undecided: eA eA2 eAx eAy eB eB2 eSide']);
});

test('keep all other events in `after` necessary', () => {
  const index = build({
    e0: '', e1: 'branches: [eA, eB, eC]', eA: '', eB: '', eC: '', eKey: 'after: [e0]',
    // Two of three lines, and something that always has to happen.
    eJoin: 'after: [eA, eB, eKey]', eAll: 'after: [eA, eB, eC]',
  });
  deepStrictEqual(order(index, 'eJoin'),
    ['earlier: e0 e1 eKey', 'excluded: eC', 'undecided: eA eAll eB']);
  deepStrictEqual(order(index, 'eC'),
    ['earlier: e1', 'excluded: eA eB eJoin', 'later: eAll', 'undecided: e0 eKey']);
  deepStrictEqual(order(index, 'eKey'), ['earlier: e0', 'possible: eJoin', 'undecided: e1 eA eAll eB eC']);
});

const PEOPLE = {
  ...STORY, cA: 'known_by: [cB]\nattitudes:\n  - {to: cB, trust: [{value: 1}, {value: 9, since: eB}]}',
  cB: '',
  rA: 'from: cA\nto: cB\nevent: eA', rB: 'from: cA\nto: cB\nevent: eB',
  rEnd: 'from: cA\nto: cB\nevent: e0\nended_by: eB', rPlain: 'from: cA\nto: cB',
  fA: 'event: eA', fB: 'event: eB', fKnown: 'known_by:\n  - {who: cA, since: eB}',
};

test('show the same states everywhere', () => {
  const index = build(PEOPLE);
  const at = (id: string) => createTimeline(index, get(index, id))!;
  const state = (relation: string, position: string) =>
    getRelationState(index, get(index, relation), at(position))!.state;
  deepStrictEqual(['e1', 'eA', 'eB', 'eEnd'].map((id) => state('rA', id)),
    ['possible', 'active', 'excluded', 'undecided']);
  // An end that belongs to another line never comes.
  deepStrictEqual(['e1', 'eA2', 'eB', 'eB2'].map((id) => state('rEnd', id)),
    ['active', 'active', 'active', 'ended']);
  const drawn = (position: string, showsAll = false) => buildRelationGraph(index,
    { center: get(index, 'cA'), getTime: at(position), showsAll });
  deepStrictEqual([drawn('eA').hiddenCount, drawn('eA', true).groups[0]!.lines[0]!.relations.length],
    [1, 4]);
  // Knowledge and numbers of the other line do not count, and may still come before it divides.
  const know = (position: string) =>
    getAwareness(index, get(index, 'fKnown'), 'cA', at(position)).state;
  deepStrictEqual(['e1', 'eA', 'eB', 'eEnd'].map(know), ['later', 'unknown', 'known', 'undecided']);
  const trust = (position: string) =>
    listCharacterNumbers(index, get(index, 'cA'), at(position))[0]!.value;
  deepStrictEqual(['e1', 'eA', 'eB2', 'eEnd'].map(trust), [1, 1, 9, undefined]);
});

test('hand over only what belongs to the line of the story position', () => {
  const index = build(PEOPLE);
  const run = (position: string, more = {}) => {
    const task = { ...createTask('new-chapter'), position, pinned: ['fA', 'fB', 'rA', 'rB'], ...more };
    const result = buildContext(index, task, { text: '' });
    return { result, text: renderContext(result, task, 'zh-tw') };
  };
  const { result, text } = run('eA');
  deepStrictEqual(result.omitted.filter(({ cause }) => cause === 'other-branch')
    .map(({ entry }) => entry.id).sort(), ['fB', 'rB']);
  doesNotMatch(text, /fB|rB|eB/);
  const before = run('e1').text;
  match(before, /# 可能的未來\n\n以下的事只在故事的其中一條線發生/);
  ok(before.indexOf('### fA') > before.indexOf('# 可能的未來'));
  doesNotMatch(before, /# 已定的未來/);
  // What the author requires cannot be left out in silence.
  deepStrictEqual(run('eA', { pinned: [], required: ['fB'] }).result.blockers.map((blocker) =>
    'cause' in blocker && blocker.cause), ['other-branch']);
  strictEqual(run('e1', { viewpoint: 'cB', pinned: ['fA'] }).result.items
    .some(({ entry }) => entry.id === 'fB'), false);
});

test('accept a requirement that every line shows', () => {
  const chapters = {
    h0: '', hA: 'unlock: [h0]\nscenes: [{reveals: [f1]}]', hB: 'unlock: [h0]\nscenes: [{reveals: [f1]}]',
    f1: '', l1: 'chapters: [h0]',
  };
  const check = (files: Record<string, string>, id = 'hEnd') => {
    const index = build(files);
    return checkRequirements(index, get(index, id)).map(({ isCertain }) => isCertain);
  };
  const either = 'unlock: [{any: [hA, hB]}]\nrequires: [f1]';
  deepStrictEqual(check({ ...chapters, hEnd: either }), [true]);
  deepStrictEqual(check({ ...chapters, hEnd: 'unlock: [hNext]\nrequires: [f1]', hNext: 'unlock: [{any: [hA, hB]}]' }), [true]);
  // One line that never shows it is enough to leave doubt.
  deepStrictEqual(check({ ...chapters, hB: 'unlock: [h0]', hEnd: either }), [false]);
  deepStrictEqual(check({ ...chapters, hC: 'unlock: [h0]', hEnd: 'unlock: [{any: [hA, hB, hC]}]\nrequires: [f1]' }), [false]);
  deepStrictEqual(check({ ...chapters, hB: 'scenes: [{reveals: [f1], scope: 支線}]', hEnd: either }), [false]);
});

/** Plans arrive that the hero only sends many years later. */
const LOOP = {
  e0: '', eGet: 'after: [e0, eSend]\nloop_start: true', eBuild: 'after: [eGet]', eSend: 'after: [eBuild]',
  eLast: 'after: [eSend]',
};

test('open a loop at its marked start', () => {
  const index = build(LOOP);
  deepStrictEqual(codes(index), []);
  deepStrictEqual(order(index, 'eGet'), ['earlier: e0', 'later: eBuild eLast eSend']);
  deepStrictEqual(order(index, 'eLast'), ['earlier: e0 eBuild eGet eSend']);
  // A loop without a start stays an error, and names the event that readers meet first.
  const read = (files: Record<string, string>) => checkStory(build({
    ...LOOP, eGet: 'after: [eSend]', ...files })).flatMap(({ diagnostics }) => diagnostics);
  const [plain, ...others] = read({});
  deepStrictEqual([plain!.code, plain!.value, others], ['story-order-cycle', undefined, []]);
  const story = { h1: 'scenes: [{events: [eBuild]}]', h2: 'unlock: [h1]\nscenes: [{events: [eGet]}, {events: [eSend]}]' };
  strictEqual(read(story)[0]!.value, 'eBuild');
  strictEqual(read({ h1: 'scenes: [{events: [eSend]}]', h2: story.h2 })[0]!.value, 'eSend');
  // Two chapters that readers can choose between leave it open.
  strictEqual(read({ h1: 'scenes: [{events: [eBuild]}]', h2: 'scenes: [{events: [eGet]}]' })[0]!.value,
    undefined);
});

test('open loops inside each other and report what stays wrong', () => {
  const nested = {
    eA: 'after: [eD]\nloop_start: true', eB: 'after: [eA, eC]\nloop_start: true',
    eC: 'after: [eB]', eD: 'after: [eC]',
  };
  const index = build(nested);
  deepStrictEqual(codes(index), []);
  deepStrictEqual(order(index, 'eC'), ['earlier: eA eB', 'later: eD']);
  deepStrictEqual(codes(build({ ...nested, eB: 'after: [eA, eC]' })), ['eB.md story-order-cycle']);
  deepStrictEqual(codes(build({ e1: 'loop_start: true', e2: 'after: [e1]' })), ['e1.md loop-start-unused']);
  deepStrictEqual(codes(build({ ...LOOP, eBuild: 'after: [eGet]\nloop_start: true' })),
    ['eGet.md loop-start-unused']);
  deepStrictEqual(codes(build({ e1: 'loop_start: soon', cA: 'loop_start: soon' })), ['e1.md field-invalid']);
});

test('draw loops and lines in the timeline', () => {
  const index = build({ ...LOOP, eLast: 'after: [eSend]\nbranches: [eA, eB]', eA: '', eB: '' });
  const { groups, circles, undecided } = buildEventTimeline(index);
  deepStrictEqual([groups.length, circles, undecided], [1, [], []]);
  const [group] = groups;
  deepStrictEqual(group!.layers.map(ids), ['e0', 'eGet', 'eBuild', 'eSend', 'eLast', 'eA eB']);
  deepStrictEqual(group!.loops.map(({ earlier, later }) => earlier.id + ' ' + later.id), ['eSend eGet']);
  deepStrictEqual(group!.links.filter(({ isBranch }) => isBranch).map(({ later }) => later.id).sort(), ['eA', 'eB']);
  const layout = layOutGroup(group!);
  const [loop] = layout.loops;
  deepStrictEqual([loop!.start.row, loop!.end.row], [3, 1]);
  // The line runs beside every card, inside the picture.
  ok(layout.cards.every(({ x }) => x + 0.5 < loop!.x) && loop!.x < layout.width);
});

test('give the right result for stories about time', () => {
  // Someone from the future is a child of a couple who only meets because of them.
  const index = build({
    cSon: '', cMother: '', eArrive: 'after: [eLeave]\nloop_start: true', eMeet: 'after: [eArrive]',
    eBorn: 'after: [eMeet]', eLeave: 'after: [eBorn]',
    r1: 'from: cSon\nto: cMother\nevent: eBorn', r2: 'from: cSon\nto: cMother\nevent: eArrive\nended_by: eMeet',
  });
  const state = (relation: string, position: string) => getRelationState(
    index, get(index, relation), createTimeline(index, get(index, position))!)!.state;
  deepStrictEqual([codes(index), state('r1', 'eArrive'), state('r1', 'eLeave'), state('r2', 'eBorn')],
    [[], 'later', 'active', 'ended']);
});

test('stay fast in a long story with many lines', () => {
  const files: Record<string, string> = {};
  for (let at = 0; at < 600; at++) {
    files['e' + at + 'x'] = (at ? 'after: [e' + (at - 1) + 'a, e' + (at - 1) + 'b]\n' : '') +
      'branches: [e' + at + 'a, e' + at + 'b]';
    files['e' + at + 'a'] = '';
    files['e' + at + 'b'] = '';
  }
  const index = build(files);
  const start = performance.now();
  const { earlier, possible, excluded } = findStoryOrder(index, get(index, 'e300a'));
  deepStrictEqual([earlier.length, possible.length, excluded.length], [301, 598, 1]);
  ok(performance.now() - start < 1000, String(performance.now() - start));
});
