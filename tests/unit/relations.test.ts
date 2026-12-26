import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { describeRelation } from '../../src/context/relation-text';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { suggestKinds } from '../../src/core/relation-kinds';
import { getRelationState } from '../../src/narrative/relation-state';
import { groupRelations } from '../../src/narrative/relations';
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
const PLAIN = { roles: {}, isMutual: false };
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
  strictEqual(describeRelation('Mara', 'Ivo', { kind: 'trust', ...PLAIN }, { state: 'active', endsHere: true }, 'en'),
    'Mara → Ivo, trust (in force, ends here)');
  strictEqual(describeRelation('Mara', 'Ivo', PLAIN, undefined, 'en'), 'Mara → Ivo');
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

const withKinds = (kinds: string) =>
  parseProjectConfig(SOURCE.replace('prefix: rel,', 'prefix: rel, kinds: ' + kinds + ','));
const KINDS = withKinds(
  '[信任, {label: 師徒, from: 徒弟, to: 師父}, {label: 手足, mutual: true}, {label: "a: b"}]');

test('kinds are read from the configuration, and mistakes are named', () => {
  deepStrictEqual(KINDS.types.find(({ key }) => key === 'relationship')!.kinds, [
    { label: '信任' }, { label: '師徒', from: '徒弟', to: '師父' }, { label: '手足', isMutual: true },
    { label: 'a: b' },
  ]);
  deepStrictEqual(CONFIG.types.map(({ kinds }) => kinds), [[], [], []]);
  for (const [kinds, field] of [
    ['信任', 'kinds'], ['[5]', 'kinds[0]'], ['[{from: 甲}]', 'kinds[0].label'],
    ['[信任, 信任]', 'kinds[1].label'], ['[{label: 甲, mutual: 1}]', 'kinds[0].mutual'],
    ['[{label: 甲, to: 5}]', 'kinds[0].to'],
  ] as const) {
    throws(() => withKinds(kinds), { field: 'relationship.' + field }, kinds);
  }
  // Without two ends there is nothing for a kind to describe.
  throws(() => parseProjectConfig(SOURCE.replace('prefix: chr,', 'prefix: chr, kinds: [信任],')),
    { field: 'character.kinds', reason: 'needs-ends' });
});

test('suggests kinds of the configuration and of the project, and marks mutual ones', () => {
  const index = load({
    ...STORY, r1: relate('愧疚'), r2: relate('虧欠'), r3: relate('虧欠'), r4: relate('信任'),
    r5: relate('愧'),
  }, KINDS);
  // The mark ¦ shows the cursor.
  const run = (marked: string) => suggestKinds(marked.replace('¦', ''), marked.indexOf('¦'), index);
  const labels = (marked: string) => run(marked)?.items.map(({ kind }) => kind.label);
  const entry = (line: string) => '---\ntype: relationship\n' + line + '\nfrom: c1\n---\n';
  deepStrictEqual(labels(entry('kind: ¦')), ['信任', '師徒', '手足', 'a: b', '虧欠', '愧', '愧疚']);
  // What is being typed is in the index as well, but it is no suggestion.
  deepStrictEqual(labels(entry('kind: 愧¦')), ['愧疚']);
  deepStrictEqual(labels(entry('kind: "手¦足" # 註')), ['手足']);
  strictEqual(run(entry('kind: a¦'))!.items[0]!.insertText, '"a: b"');

  const text = entry('kind: 手¦');
  const { start, end, mutualAt } = run(text)!;
  const plain = text.replace('¦', '');
  deepStrictEqual([plain.slice(start, end), plain.slice(mutualAt)], ['手', 'from: c1\n---\n']);
  // The author's own mark stays, and an unfinished file has no line below.
  strictEqual(run(entry('mutual: false\nkind: 手¦'))!.mutualAt, undefined);
  strictEqual(run('---\ntype: relationship\nkind: 手¦')!.mutualAt, 23);
  for (const other of [
    entry('kin¦d: 信任'), entry('name: ¦'), entry('kind: 信任 # 註¦'),
    '---\ntype: character\nkind: ¦\n---\n', '---\ntype: relationship\n---\nkind: ¦',
  ]) {
    strictEqual(run(other), undefined, other);
  }
});

test('a mutual relation is listed once at both ends, and roles belong to their own end', () => {
  const files = {
    ...STORY, r1: relate('手足', 'mutual: true'), r2: relate('師徒', 'event: e1'), r3: relate('手足', 'event: e1'),
    r4: relate('自訂', 'mutual: yes please'),
  };
  const index = load(files, KINDS);
  // Any kind is fine, but the mark has to be true or false.
  deepStrictEqual(index.problems.flatMap(({ path, diagnostics }) =>
    diagnostics.map(({ code, field }) => [path, code, field])), [['r4', 'field-invalid', 'mutual']]);
  const read = (id: string) => groupRelations(index, get(index, id)).relationships
    .map(({ entry, others, isOutgoing, isMutual, role }) =>
      [entry.id, others[0]!.id, isMutual ? 'both' : isOutgoing, role]);
  deepStrictEqual(read('c1'), [
    ['r1', 'c2', 'both', undefined], ['r2', 'c2', true, '師父'], ['r3', 'c2', true, undefined],
    ['r4', 'c2', true, undefined],
  ]);
  deepStrictEqual(read('c2'), [
    ['r1', 'c1', 'both', undefined], ['r2', 'c1', false, '徒弟'], ['r3', 'c1', false, undefined],
    ['r4', 'c1', false, undefined],
  ]);

  const task = { ...createTask(), pinned: ['r1', 'r2'], position: 'e2' };
  const output = renderContext(buildContext(index, task, { text: '' }), task, 'zh_tw').split('\n');
  ok(output.includes('送信人 ↔ 港務長，手足（先後未定）'));
  ok(output.includes('送信人（徒弟）→ 港務長（師父），師徒（成立）'));
  strictEqual(describeRelation('Mara', 'Ivo',
    { kind: 'apprenticeship', roles: { from: 'apprentice', to: 'master' }, isMutual: false },
    { state: 'active' }, 'en'), 'Mara (apprentice) → Ivo (master), apprenticeship (in force)');
  strictEqual(describeRelation('Mara', 'Ivo', { ...PLAIN, isMutual: true }, undefined, 'zh_tw'), 'Mara ↔ Ivo');
});
