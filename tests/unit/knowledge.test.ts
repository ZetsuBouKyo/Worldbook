import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { describeKnowledge } from '../../src/context/knowledge-text';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findIdAt, suggestReferences } from '../../src/core/reference-lookup';
import { findRelatedEntries } from '../../src/core/related-entries';
import { buildHandoff } from '../../src/export/handoff';
import { findImpact } from '../../src/narrative/impact';
import { findInformed, getAwareness, listKnowledge } from '../../src/narrative/knowledge';
import { createTimeline } from '../../src/narrative/story-position';
import type { PositionSide } from '../../src/narrative/story-position';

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
    strictEqual(getAwareness(index, get(index, 'f1'), 'c1').state, 'unknown', item);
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
  const aware = (id: string) => ['c1', 'c2', 'c3'].map((who) => getAwareness(index, get(index, id), who).state);
  // Nobody wrote down who else knows, so the victim is not recorded as unaware.
  deepStrictEqual(aware('e1'), ['known', 'known', 'unrecorded']);
  deepStrictEqual(aware('e2'), ['known', 'unknown', 'known']);
  // A record that cannot be read must not fall back to the participant.
  deepStrictEqual(aware('e3'), ['unknown', 'unknown', 'unknown']);
  deepStrictEqual(findInformed(index, get(index, 'e2')).map(({ character }) => character.name),
    ['送信人', '賣燈人', '港務長']);

  const plain = load({ ...PEOPLE, e1: 'participants: [c1]' },
    parseProjectConfig(SOURCE.replace(', knows: true', '')));
  strictEqual(getAwareness(plain, get(plain, 'e1'), 'c1').state, 'unrecorded');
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
    [['f3', 'not-known']]);
  strictEqual(renderContext(result, task, 'zh_tw').split('## 角色的認知')[1], [
    '', '', '- 送信人知道（1／100，平常想不起來，遇到相關的事才會想起）：燈號',
    '- 送信人誤信（100／100，深信不疑，看到證據也會找理由）：以為是弟弟', ''].join('\n'));
  strictEqual(/假信|原文f1|暗門/.test(renderContext(result, task, 'zh_tw')), false);
  // The author's own view has no such section.
  const author = { ...task, viewpoint: undefined };
  const plain = buildContext(index, author, { text: '' });
  deepStrictEqual(plain.beliefs, []);
  strictEqual(renderContext(plain, author, 'zh_tw').includes('認知'), false);
});

const STORY = parseProjectConfig(SOURCE.replace('victim: {target: character}',
  'after: {target: event, many: true, story_order: true}'));
const EVENTS = { ...PEOPLE, e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e1]' };

test('the story position decides which record counts', () => {
  const index = load({
    ...EVENTS,
    f1: 'title: 假信\nknown_by:\n  - {who: c1, since: e3}\n' +
      '  - {who: c1, as: mistaken, since: e2, belief: 是弟弟寫的}\n  - {who: c1, as: suspects, belief: 有點怪}',
    f2: 'title: 暗號\nknown_by: [{who: c1, since: e4}]',
    f3: 'title: 燈塔\nknown_by: [{who: c1, since: e2}, {who: c1, since: e4, strength: 50}]',
    f4: 'title: 失效\nknown_by: [{who: c1, since: e9}]',
    f5: 'title: 同時\nknown_by: [{who: c1, since: e2}, {who: c1, since: e2, strength: 0}]',
  }, STORY);
  const at = (id: string, position: string, side: PositionSide = 'at') => {
    const { state, knowledge } = getAwareness(index, get(index, id), 'c1',
      createTimeline(index, get(index, position), side));
    return knowledge ? state + ' ' + knowledge.as : state;
  };
  deepStrictEqual(['e1', 'e2', 'e3'].map((position) => at('f1', position)),
    ['belief suspects', 'belief mistaken', 'known knows']);
  strictEqual(at('f1', 'e3', 'before'), 'belief mistaken');
  deepStrictEqual([at('f2', 'e1'), at('f2', 'e4'), at('f2', 'e2')], ['later', 'known knows', 'undecided']);
  strictEqual(at('f4', 'e3'), 'undecided');
  deepStrictEqual([at('f5', 'e1'), at('f5', 'e2')], ['later', 'unknown']);
  // Both came first here, but nothing says which of them was the later one.
  const joined = load({
    ...EVENTS, e5: 'after: [e2, e4]', f3: 'known_by: [{who: c1, since: e2}, {who: c1, since: e4}]',
    e6: 'after: [e6]', f6: 'known_by: [{who: c1, since: e6}]',
  }, STORY);
  const timeline = createTimeline(joined, get(joined, 'e5'));
  strictEqual(getAwareness(joined, get(joined, 'f3'), 'c1', timeline).state, 'undecided');
  strictEqual(getAwareness(joined, get(joined, 'f6'), 'c1', timeline).state, 'undecided');
});

test('what the character learns later stays out, and unclear cases are up to the author', () => {
  const index = load({
    ...EVENTS, e4: 'title: 起霧\nafter: [e1]\nparticipants: [c1]', e3: 'title: 查信\nafter: [e2]\nparticipants: [c1]',
    f1: 'title: 假信\nknown_by: [{who: c1, since: e3}]', f2: 'title: 暗號\nknown_by: [{who: c1, since: e4}]',
    f3: 'title: 舊帳\nknown_by: [c1]', f4: 'title: 傳聞',
    f5: 'title: 密道\nknown_by: [{who: c1, as: can_infer, strength: 40, belief: 牆後有風聲}]\nexternal_use: forbidden',
  }, STORY);
  const run = (change: Partial<ContextTask>) => {
    const task = { ...createTask(), viewpoint: 'c1', position: 'e2', ...change };
    const result = buildContext(index, task, { text: '起霧、查信、假信、暗號、舊帳、傳聞與密道' });
    return {
      result, output: renderContext(result, task, 'zh_tw'),
      causes: Object.fromEntries(result.omitted.map(({ entry, cause }) => [entry.id, cause])),
      items: result.items.map(({ entry }) => entry.id).sort(),
    };
  };
  const plain = run({});
  deepStrictEqual(plain.causes, {
    e1: 'knowledge-unrecorded', e3: 'not-yet', e4: 'knowledge-undecided', f1: 'learned-later', f2: 'knowledge-undecided',
    f4: 'knowledge-unrecorded', f5: 'external-forbidden',
  });
  deepStrictEqual(plain.items, ['c1', 'e2', 'f3']);
  ok(plain.result.items.find(({ entry }) => entry.id === 'f3')!.notices.includes('learning-unrecorded'));
  strictEqual(plain.output.includes('風聲'), false);

  const pinned = run({ pinned: ['f1', 'f2', 'f4', 'f5', 'e3'] });
  deepStrictEqual(pinned.causes,
    { e1: 'knowledge-unrecorded', e4: 'knowledge-undecided', f1: 'learned-later', f5: 'external-forbidden' });
  ok(pinned.output.includes('### 暗號（無法判定視角角色是否知情）'));
  ok(pinned.output.includes('### 傳聞（沒有記錄視角角色知情）'));
  ok(pinned.output.split('# 已定的未來')[1]!.includes('### 查信\n'));
  // The position itself gets no remark, and the same input gives the same result.
  ok(pinned.output.includes('### e2\n'));
  deepStrictEqual(run({ pinned: ['f1', 'f2', 'f4', 'f5', 'e3'] }).result, pinned.result);
  // Requiring what cannot be told stops the handoff.
  deepStrictEqual(run({ required: ['f1'] }).result.blockers.map(({ code }) => code), ['required-blocked']);
});

test('a belief is handed over alone, and the weakest gives way first', () => {
  const belief = (strength: number) => 'known_by: [{who: c1, as: suspects, strength: ' + strength +
    ', belief: ' + '長'.repeat(30) + strength + '}]';
  const index = load({
    ...PEOPLE, f1: 'title: 甲事\n' + belief(20), f2: 'title: 乙事\n' + belief(90), f3: 'title: 丙事\n' + belief(50),
    f4: 'title: 丁事\nknown_by: [{who: c1, as: mistaken, belief: "丁事[[f4]]\\n是假的"}]',
  });
  const run = (backgroundLimit: number, change: Partial<ContextTask> = {}) => {
    const task = { ...createTask(), viewpoint: 'c1', overrides: { backgroundLimit }, ...change };
    return { task, result: buildContext(index, task, { text: '甲事、乙事與丙事' }) };
  };
  const { task, result } = run(8000);
  deepStrictEqual(result.beliefs.map(({ entry }) => entry.id), ['f2', 'f3', 'f1']);
  const { background } = result.tokens;
  const tight = run(background - 1).result;
  deepStrictEqual(tight.beliefs.map(({ entry }) => entry.id), ['f2', 'f3']);
  deepStrictEqual(tight.omitted.map(({ entry, cause }) => [entry.id, cause]), [['f1', 'over-budget']]);
  strictEqual(tight.tokens.background <= background - 1, true);
  // Neither the text nor the list of sources tells which entry it is about.
  const handoff = buildHandoff(index, task, result, []);
  strictEqual(/[甲乙丙]事|原文f|f[1-4]/.test(handoff.task + handoff.sources), false);

  // The text of another entry can still give the name away, so the author is warned.
  const telling = load({
    ...PEOPLE, c2: ['title: 港務長', 'summary: 無'].join('\n'),
    f1: 'title: 甲事\n' + belief(20), f2: 'title: 談到甲事\nknown_by: [c1]', f3: 'title: 旁事\nknown_by: [c1]',
  });
  deepStrictEqual(buildContext(telling, { ...task, pinned: ['f1', 'f2', 'f3'] }, { text: '' }).items
    .filter(({ notices }) => notices.includes('mentions-unknown')).map(({ entry }) => entry.id), ['f2']);

  const named = run(8000, { pinned: ['f4'] }).result.beliefs.find(({ entry }) => entry.id === 'f4')!;
  ok(named.notices.includes('belief-names-entry'));
  strictEqual(named.belief.includes('\n'), false);
  strictEqual(run(8000, { required: ['f1'] }).result.blockers.length, 0);
  strictEqual(run(8000, { excluded: ['f1'] }).result.omitted[0]!.cause, 'excluded');
  const [strongest] = result.beliefs;
  strictEqual(describeKnowledge('Mara', strongest!.knowledge, 'a\nb', 'en'),
    '- Mara suspects (90/100, keeps it in mind and looks into it): a b');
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
