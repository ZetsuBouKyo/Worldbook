import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { buildHandoff, findLeaks } from '../../src/export/handoff';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline, listPositionTypes } from '../../src/narrative/story-position';
import type { PositionSide } from '../../src/narrative/story-position';

const SOURCE = `schema_version: 1
project_id: position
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
    references: {after: {target: event, many: true, story_order: true}}
  fact:
    label: 事實
    prefix: fct
    directory: notes
    references:
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
  character: {label: 角色, prefix: chr, directory: notes}
`;
const CONFIG = parseProjectConfig(SOURCE);
const TYPES: Record<string, string> =
  { l: 'list', c: 'chapter', e: 'event', f: 'fact', p: 'character' };

/** The first letter of an ID gives its type. Values are the fields and the text. */
function load(files: Record<string, string | [string, string]>, config = CONFIG): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(files).map(([id, content]) => {
    const [fields, body] = typeof content === 'string' ? [content, '內文' + id] : content;
    return parseEntryFile({
      path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\nstatus: spec\n${fields}\n---\n\n${body}\n`,
    }, config);
  }));
}

const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;

/** Lists the entries by time. An exclamation mark stands for an ended one. */
function times(index: ProjectIndex, position: string, side?: PositionSide) {
  const timeline = createTimeline(index, get(index, position), side)!;
  const result: Record<string, string> = {};
  for (const entry of index.entries) {
    const { time = 'none', isEnded } = timeline(entry);
    result[time] = [result[time], entry.id + (isEnded ? '!' : '')].filter(Boolean).join(' ');
  }
  return result;
}

function run(index: ProjectIndex, change: Partial<ContextTask>, text = '') {
  const task = { ...createTask('new-chapter'), ...change };
  const result = buildContext(index, task, { text });
  return {
    task, result,
    output: renderContext(result, task, 'zh_tw'),
    ids: result.items.map(({ entry }) => entry.id),
    causes: Object.fromEntries(result.omitted.map(({ entry, cause }) => [entry.id, cause])),
  };
}

test('the three sides of an event sort what happened, happens and will happen', () => {
  const index = load({ e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e1]', p1: '' });
  deepStrictEqual(times(index, 'e2'),
    { past: 'e1', present: 'e2', future: 'e3', undecided: 'e4', none: 'p1' });
  deepStrictEqual(times(index, 'e2', 'before'),
    { past: 'e1', future: 'e2 e3', undecided: 'e4', none: 'p1' });
  deepStrictEqual(times(index, 'e2', 'after'),
    { past: 'e1 e2', future: 'e3', undecided: 'e4', none: 'p1' });
  // Before the first event of all, there is nothing but the future.
  deepStrictEqual(times(index, 'e1', 'before'), { future: 'e1 e2 e3 e4', none: 'p1' });
});

test('nothing is certain inside a circle or for a missing event', () => {
  const index = load({
    e1: 'after: [e3]', e2: 'after: [e1]', e3: 'after: [e2]', f1: 'event: e_missing', f2: 'event: ""',
  });
  deepStrictEqual(times(index, 'e1'), { present: 'e1', undecided: 'e2 e3 f1', none: 'f2' });
});

test('chapters are compared by their own order first and then by their events', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e3]', e5: 'after: [e4]',
    c1: 'scenes: [{events: [e1]}]', c2: 'scenes: [{events: [e4]}, {events: [e2]}]',
    c3: 'scenes: [{events: [e5]}]', c4: 'scenes: [{mentions: [e1]}]', c5: 'after: [c2]',
    c6: 'scenes: [{events: [e4]}, {events: [e5]}]',
  });
  // The second chapter looks back, so the event between its two events stays undecided.
  deepStrictEqual(times(index, 'c2'), {
    past: 'c1 e1', present: 'c2 e2 e4', undecided: 'c4 c6 e3', future: 'c3 c5 e5',
  });
  // Seen from an event, a chapter that goes on beyond it is not simply known.
  deepStrictEqual(times(index, 'e4'), {
    past: 'c1 e1 e2 e3', present: 'c2 e4', undecided: 'c4 c5 c6', future: 'c3 e5',
  });
});

test('facts begin and end with their events', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: '',
    f1: 'event: e1', f2: 'event: e2', f3: 'event: e3', f4: 'event: e1\nended_by: e2',
    f5: 'event: e1\nended_by: e3', f6: 'event: e1\nended_by: e4', f7: 'ended_by: e1', f8: '',
  });
  deepStrictEqual(times(index, 'e3'), {
    past: 'e1 e2 f1 f2 f4! f5 f7!', present: 'e3 f3', undecided: 'e4 f6', none: 'f8',
  });
  deepStrictEqual(checkStory(index), []);
  const reversed = load({ e1: '', e2: 'after: [e1]', f1: 'event: e2\nended_by: e1' });
  deepStrictEqual(checkStory(reversed).flatMap(({ path, diagnostics }) =>
    diagnostics.map(({ code, field, id, names, line }) => [path, code, field, id, names, line])),
  [['f1', 'validity-reversed', 'ended_by', 'e1', ['e1', 'e2'], 6]]);
  // Indirect statements count too. What nothing compares, or what belongs to a circle, does not.
  const far = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e3, e1]', e5: 'after: [e1]',
    e6: 'after: [e7]', e7: 'after: [e6]',
    f1: 'event: e4\nended_by: e1', f2: 'event: e4\nended_by: e5', f3: 'event: e6\nended_by: e7',
    f4: 'event: e1\nended_by: e1',
  });
  deepStrictEqual(checkStory(far).map(({ path, diagnostics }) =>
    [path, diagnostics.map(({ code }) => code).join()]),
  [['e6', 'story-order-cycle'], ['f1', 'validity-reversed']]);
});

test('fields for the beginning and the end need one target with an order', () => {
  const change = (from: string, to: string) => () => parseProjectConfig(SOURCE.replace(from, to));
  throws(change('event: {target: event, valid_from', 'event: {target: event, many: true, valid_from'),
    /fact\.references\.event\.valid_from/);
  throws(change('ended_by: {target: event', 'ended_by: {target: character'),
    /fact\.references\.ended_by\.valid_until/);
  throws(change('valid_until: true', 'valid_from: true'), /ended_by\.valid_from/);
  throws(change('valid_until: true', 'valid_from: true, valid_until: true'), /ended_by\.valid_until/);
  throws(change('valid_until: true', 'valid_until: 1'), /ended_by\.valid_until/);
});

test('the future is handed over apart, and undecided or ended entries are marked', () => {
  const index = load({
    e1: 'title: 初次送信', e2: 'title: 弟弟失蹤\nafter: [e1]',
    e3: ['title: 查出假信\nafter: [e2]', '港務長承認了。'], e4: 'title: 海上起霧\nafter: [e1]',
    f1: 'title: 信任港務長\nevent: e1\nended_by: e2',
    p1: ['title: 送信人', '後來她會查出假信。'],
  });
  const { output, ids, result, task } = run(index, {
    position: 'e2', positionSide: 'after', pinned: ['e1', 'e4', 'f1', 'p1'],
  });
  deepStrictEqual(ids, ['e1', 'e2', 'e4', 'p1', 'f1', 'e3']);
  const [background, future] = output.split('# 已定的未來');
  strictEqual(future, '\n\n以下的事還沒發生。內容不可與它們矛盾，也不可讓角色得知或在文中透露。' +
    '\n\n### 查出假信\n\n港務長承認了。\n');
  ok(background!.includes('### 海上起霧（先後未定）') && background!.includes('### 信任港務長（已結束）'));
  // A character's text can tell their whole life. The author has to look at it.
  deepStrictEqual(result.items.filter(({ notices }) => notices.includes('mentions-future'))
    .map(({ entry }) => entry.id), ['p1']);
  const { sources } = JSON.parse(buildHandoff(index, task, result, []).sources) as {
    sources: { id: string; time: string | null; ended?: boolean }[];
  };
  deepStrictEqual(sources.map(({ id, time, ended }) => [id, time, ended]), [
    ['e1', 'past', undefined], ['e2', 'past', undefined], ['e4', 'undecided', undefined],
    ['p1', null, undefined], ['f1', 'past', true], ['e3', 'future', undefined],
  ]);
  // Only the future is left when everything else is still to come.
  ok(run(index, { position: 'e1', positionSide: 'before' }).output.startsWith('# 已定的未來\n'));
  ok(renderContext(result, task, 'en').includes('# Settled future\n\nNone of this'));
});

test('a viewpoint keeps the future out unless the author adds it', () => {
  const index = load({
    e1: 'known_by: [p1]', e2: 'after: [e1]\nknown_by: [p1]', e3: 'after: [e2]\nknown_by: [p2]',
    p1: '', p2: '',
  });
  const view = { position: 'e1', viewpoint: 'p1' };
  const plain = run(index, view, '[[e3]]');
  deepStrictEqual(plain.ids, ['e1', 'p1']);
  deepStrictEqual([plain.causes.e2, plain.causes.e3], ['not-yet', 'not-known']);
  const pinned = run(index, { ...view, pinned: ['e2'] });
  strictEqual(pinned.output.split('# 已定的未來')[1]!.includes('內文e2'), true);
  // Before an event, choosing it as the position does not reveal it.
  deepStrictEqual(run(index, { ...view, positionSide: 'before' }).causes.e1, 'not-yet');
});

test('the future leads to nothing else, except from the story position', () => {
  const index = load({ e1: '', e2: 'after: [e1]', e3: 'after: [e2]' });
  deepStrictEqual(run(index, { position: 'e1', pinned: ['e2'] }).ids, ['e1', 'e2']);
  deepStrictEqual(run(index, { position: 'e2', positionSide: 'before' }).ids, ['e1', 'e2', 'e3']);
});

test('forbidden entries stay out of the future as well', () => {
  const index = load({
    e1: '', e2: ['title: 沉船真相\nafter: [e1]\nexternal_use: forbidden', '是港務長鑿穿了船底的木板。'],
  });
  const { task, result, causes, output } = run(index, { position: 'e1', pinned: ['e2'] });
  deepStrictEqual(causes, { e2: 'external-forbidden' });
  strictEqual(output.includes('未來'), false);
  deepStrictEqual(findLeaks(index, buildHandoff(index, task, result, [])), []);
});

test('projects without a story order get the same background as before', () => {
  const config = parseProjectConfig(SOURCE.replaceAll(', story_order: true', '')
    .replace(', valid_from: true', '').replace(', valid_until: true', ''));
  const index = load({ e1: '', e2: 'after: [e1]' }, config);
  deepStrictEqual(listPositionTypes(index), []);
  strictEqual(createTimeline(index, get(index, 'e1')), undefined);
  const { result, output } = run(index, { position: 'e1', positionSide: 'before' });
  strictEqual(result.items.some((item) => 'when' in item), false);
  strictEqual(output.includes('未來'), false);
  // A character is no place in the story, even where an order exists.
  const ordered = load({ e1: '', p1: '' });
  deepStrictEqual(listPositionTypes(ordered), ['chapter', 'event']);
  strictEqual(createTimeline(ordered, get(ordered, 'p1')), undefined);
});
