import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { describeRelation } from '../../src/context/relation-text';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { getRelationState, groupRelations } from '../../src/narrative/relations';
import { createTimeline } from '../../src/narrative/story-position';

const SOURCE = `schema_version: 1
project_id: relations
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: characters}
  event: {label: 事件, prefix: evt, directory: events, references: {after: {target: event, many: true, story_order: true}}}
  relationship: {label: 關係, prefix: rel, directory: relationships, references: {from: {target: character}, to: {target: character}, event: {target: event, valid_from: true}, ended_by: {target: event, valid_until: true}}}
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
const relate = (kind: string, rest = '', ends = 'from: c1\nto: c2') =>
  `title: 關係${kind}\nkind: ${kind}\n${ends}\n${rest}`;
// e4 follows e1 on another branch, so nothing says whether it comes before e2 or e3.
const STORY = {
  c1: 'title: 送信人', c2: 'title: 港務長', c3: 'title: 賣燈人',
  e1: 'title: 初次送信', e2: 'title: 起霧\nafter: [e1]', e3: 'title: 查信\nafter: [e2]',
  e4: 'title: 點燈\nafter: [e1]',
};
const RELATIONS = {
  ...STORY,
  r1: relate('憤怒', 'event: e3'),
  r2: relate('信任', 'event: e1\nended_by: e2'),
  r3: relate('師徒', 'event: e1'),
  r4: relate('利用', 'event: e2', 'from: c2\nto: c1'),
};

test('the state of a relation follows from the events with which it begins and ends', () => {
  const index = load({ ...RELATIONS, r5: relate('猜疑', 'event: e4'), r6: relate('懷念') });
  const at = (id: string, position: string, side: 'before' | 'at' = 'at') => {
    const state = getRelationState(
      index, get(index, id), createTimeline(index, get(index, position), side)!)!;
    return state.endsHere ? state.state + ' here' : state.state;
  };
  deepStrictEqual(['e1', 'e2', 'e3'].map((position) => at('r2', position)),
    ['active', 'active here', 'ended']);
  strictEqual(at('r2', 'e2', 'before'), 'active');
  deepStrictEqual(['e2', 'e3'].map((position) => at('r1', position)), ['later', 'active']);
  deepStrictEqual([at('r5', 'e3'), at('r5', 'e4'), at('r6', 'e3')], ['undecided', 'active', 'undecided']);
  // A project that marks neither field records no time, so it gets no states.
  const plain = parseProjectConfig(SOURCE.replace(', valid_from: true', '').replace(', valid_until: true', ''));
  const old = load(RELATIONS, plain);
  strictEqual(getRelationState(old, get(old, 'r1'), createTimeline(old, get(old, 'e2'))!), undefined);
});

test('relations of the same two are listed from early to late, one direction after the other', () => {
  const read = (files: Record<string, string>, id = 'c1') => {
    const index = load(files);
    return groupRelations(index, get(index, id)).relationships.map((item) => [
      item.kind, item.isOutgoing, item.start?.id, item.end?.id, item.isOrderUndecided ?? false,
    ]);
  };
  deepStrictEqual(read(RELATIONS), [
    ['信任', true, 'e1', 'e2', false], ['師徒', true, 'e1', undefined, false],
    ['憤怒', true, 'e3', undefined, false], ['利用', false, 'e2', undefined, false],
  ]);
  deepStrictEqual(read(RELATIONS, 'c2').map(([kind, isOutgoing]) => [kind, isOutgoing]),
    [['信任', false], ['師徒', false], ['憤怒', false], ['利用', true]]);
  // Another character in between does not split the relations of the two.
  const mixed = read({
    ...STORY, r1: relate('憤怒', 'event: e3'), r2: relate('買燈', 'event: e1', 'from: c1\nto: c3'),
    r3: relate('猜疑', 'event: e4'), r4: relate('懷念'), r5: relate('師徒', 'event: e1'),
  });
  deepStrictEqual(mixed.map(([kind, , , , isUndecided]) => [kind, isUndecided]), [
    ['師徒', true], ['憤怒', true], ['猜疑', true], ['懷念', true], ['買燈', false],
  ]);
});

function run(files: Record<string, string>, change: Partial<ContextTask> = {}) {
  const index = load(files);
  const pinned = Object.keys(files).filter((id) => id.startsWith('r'));
  const task = { ...createTask(), pinned, ...change };
  const result = buildContext(index, task, { text: '' });
  return { result, output: renderContext(result, task, 'zh_tw') };
}
const lines = (output: string) => output.split('\n').filter((line) => line.includes(' → '));

test('the background tells who relates to whom, and whether it holds at the position', () => {
  const { output } = run(RELATIONS, { position: 'e2' });
  deepStrictEqual(lines(output).sort(), [
    '港務長 → 送信人，利用（成立）', '送信人 → 港務長，信任（成立，在此結束）',
    '送信人 → 港務長，師徒（成立）', '送信人 → 港務長，憤怒（尚未開始）',
  ].sort());
  ok(output.split('# 已定的未來')[1]!.includes('憤怒（尚未開始）'));
  ok(lines(run(RELATIONS, { position: 'e3' }).output).includes('送信人 → 港務長，信任（已結束）'));
  ok(lines(run({ ...STORY, r1: relate('懷念') }, { position: 'e3' }).output)
    .includes('送信人 → 港務長，懷念（先後未定）'));
  // Without a position there is nothing to compare with.
  ok(lines(run(RELATIONS).output).includes('送信人 → 港務長，信任'));
  strictEqual(describeRelation('Mara', 'Ivo', 'trust', { state: 'active', endsHere: true }, 'en'),
    'Mara → Ivo, trust (in force, ends here)');
  strictEqual(describeRelation('Mara', 'Ivo', undefined, undefined, 'en'), 'Mara → Ivo');
  deepStrictEqual(run(RELATIONS, { position: 'e2' }).result, run(RELATIONS, { position: 'e2' }).result);
});

test('an ended relation gives way first when space runs out', () => {
  const files = { ...STORY, r1: relate('信任', 'event: e1\nended_by: e2'), r2: relate('師徒', 'event: e1') };
  // Characters and other events have a lower priority, so they would give way before both.
  const change = { position: 'e3', excluded: ['c1', 'c2', 'e1', 'e2'] };
  const { background } = run(files, change).result.tokens;
  const { result } = run(files, { ...change, overrides: { backgroundLimit: background - 1 } });
  deepStrictEqual(result.items.map(({ entry }) => entry.id), ['e3', 'r2']);
  ok(result.omitted.some(({ entry, cause }) => entry.id === 'r1' && cause === 'over-budget'));
  ok(result.tokens.background <= background - 1);
});

test('the line is left out when one end may not be named', () => {
  const secret = run({ ...RELATIONS, c2: 'title: 港務長\nexternal_use: forbidden' });
  deepStrictEqual(lines(secret.output), []);
  strictEqual(secret.output.includes('港務長'), false);
  // Forgotten, mistaken and learned later all mean that the character cannot name the other.
  for (const known of [
    '{who: c1, strength: 0}', '{who: c1, as: mistaken, belief: 只是路人}', '{who: c1, since: e3}', 'c3',
  ]) {
    const { result, output } = run({
      ...STORY, c2: 'title: 港務長\nknown_by: [' + known + ']',
      r1: 'title: 與港務長有關\nkind: 信任\nfrom: c1\nto: c2\nevent: e1\nknown_by: [c1]',
      r2: 'title: 舊識\nkind: 師徒\nfrom: c1\nto: c2\nevent: e1\nknown_by: [c1]',
    }, { viewpoint: 'c1', position: 'e2' });
    deepStrictEqual(lines(output), [], known);
    // The title still gives the name away, which only the author can change.
    deepStrictEqual(result.items.filter(({ notices }) => notices.includes('mentions-unknown'))
      .map(({ entry }) => entry.id), ['r1'], known);
  }
  // No record at all is no reason to hide the name.
  strictEqual(lines(run({ ...STORY, r1: relate('信任', 'event: e1\nknown_by: [c1]') },
    { viewpoint: 'c1', position: 'e2' }).output).length, 1);
  // An end that is missing leaves nothing to say.
  deepStrictEqual(lines(run({ ...STORY, r1: relate('信任', '', 'from: c1') }).output), []);
});
