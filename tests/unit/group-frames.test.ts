import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { connectBoxes, crossesBox, findPart, GEOMETRY_SCRIPT } from '../../src/editor/graph-geometry';
import { CARD, layOutGraph, measureLabel } from '../../src/editor/graph-layout';
import type { GraphArrangement, GraphLayout } from '../../src/editor/graph-layout';
import { buildRelationGraph, MAX_CHARACTERS } from '../../src/narrative/relation-graph';
import type { GraphScope } from '../../src/narrative/relation-graph';
import { createTimeline } from '../../src/narrative/story-position';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: frames
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: notes, references: {organizations: {target: organization, many: true}}}
  organization: {label: 群組, prefix: org, directory: notes, references: {organizations: {target: organization, many: true}}}
  event: {label: 事件, prefix: evt, directory: notes, references: {after: {target: event, many: true, story_order: true}}}
  relationship:
    label: 關係
    prefix: rel
    directory: notes
    references:
      from: {target: character, also: [organization]}
      to: {target: character, also: [organization]}
      event: {target: event, valid_from: true}
`);
const TYPES: Record<string, string> = {
  p: 'character', o: 'organization', e: 'event', r: 'relationship',
};

/** The first letter of an ID is its type. */
function load(files: Record<string, string>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({ path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\n${fields}\n---\n` }, CONFIG)));
}
const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const relate = (from: string, to: string, rest = '') => `from: ${from}\nto: ${to}\n${rest}`;
const belong = (...ids: string[]) => `organizations: [${ids.join(', ')}]`;

/** Three layers, with relations inside a frame, between frames, and to a frame. */
const MILL = {
  o1: '', o2: belong('o1'), o3: belong('o2'), o4: belong('o1'), o5: '', o6: belong('o1'),
  p1: belong('o1'), p2: belong('o2', 'o4'), p3: belong('o3'), p4: belong('o3'), p5: belong('o4'),
  p6: belong('o5'), p7: '',
  r1: relate('p3', 'p4', 'mutual: true'), r2: relate('p3', 'p5'), r3: relate('o5', 'o1'),
  r4: relate('p6', 'p3'), r5: relate('o3', 'o4'), r6: relate('p2', 'o1'), r7: relate('p7', 'p5'),
};

/** Cards as `card<frame+tag`, frames, and lines. */
function show(index: ProjectIndex, id?: string, options: GraphScope = {}): string[] {
  const { groups } = buildRelationGraph(index, { ...options, ...(id ? { center: get(index, id) } : {}) });
  return [
    groups.flatMap(({ characters }) => characters).map(({ entry, frame, tags, foldedCount }) =>
      entry.id + (frame ? '<' + frame.id : '') + tags.map((tag) => '+' + tag.id).join('') +
      (foldedCount === undefined ? '' : '*' + foldedCount)).sort().join(' '),
    groups.flatMap(({ frames }) => frames).map(({ entry, frame, omittedCount }) =>
      entry.id + (frame ? '<' + frame.id : '') + (omittedCount ? ' -' + omittedCount : '')).join(' '),
    groups.flatMap(({ lines }) => lines).map(({ ends, relations, inner }) =>
      ends.map((end) => end.id).join('-') + (relations.length ? '' : '!') +
      (inner.length > 1 ? inner.length : '')).sort().join(' '),
  ];
}

/** Everything in which a card or frame lies, and itself. */
function climb({ cards, frames }: GraphLayout, path: string): Set<string> {
  const around = new Set<string>();
  const items = [...cards, ...frames];
  for (let step: string | undefined = path; step !== undefined;
    step = items.find((item) => item.path === step)!.frame) {
    around.add(step);
  }
  return around;
}

/** Checks places and lines, and returns how many lines pass through an unrelated frame. */
function check(layout: GraphLayout): number {
  const cards = layout.cards.map((card) => ({ ...card, ...CARD }));
  const boxes = [...cards, ...layout.frames];
  boxes.forEach((a, position) => {
    ok(a.x - a.width / 2 >= 0 && a.y - a.height / 2 >= 0 &&
      a.x + a.width / 2 <= layout.width && a.y + a.height / 2 <= layout.height, a.path);
    for (const b of boxes.slice(position + 1)) {
      const isApart = Math.abs(a.x - b.x) * 2 >= a.width + b.width ||
        Math.abs(a.y - b.y) * 2 >= a.height + b.height;
      const [inner, outer] = climb(layout, a.path).has(b.path) ? [a, b] : [b, a];
      const isInside = climb(layout, inner.path).has(outer.path);
      ok(isInside ? Math.abs(inner.x - outer.x) * 2 < outer.width - inner.width &&
        Math.abs(inner.y - outer.y) * 2 < outer.height - inner.height : isApart, a.path + ' ' + b.path);
    }
  });
  const labels = layout.lines.flatMap(({ label }) =>
    label ? [{ ...label, width: measureLabel(label.text), height: 16 }] : []);
  labels.forEach((a, position) => [...cards, ...labels.slice(position + 1)].forEach((b) =>
    ok(Math.abs(a.x - b.x) * 2 >= a.width + b.width || Math.abs(a.y - b.y) * 2 >= a.height + b.height)));
  return layout.lines.filter(({ key, way }) => {
    const ends = JSON.parse(key) as string[];
    const passes = (box: (typeof boxes)[0]) => way.some((point, position) =>
      position > 0 && crossesBox(box, way[position - 1]!, point, 0));
    cards.filter(({ path }) => !ends.includes(path)).forEach((card) => ok(!passes(card), key + ' ' + card.path));
    const known = new Set(ends.flatMap((path) => [...climb(layout, path)]));
    return layout.frames.some((frame) => !known.has(frame.path) && passes(frame));
  }).length;
}

function draw(
  index: ProjectIndex, scope: GraphScope, arrangement: GraphArrangement = 'rings',
): GraphLayout {
  const { groups, hub } = buildRelationGraph(index, scope);
  return layOutGraph(groups, () => ['師徒', '1'], hub?.path, arrangement);
}

test('a group in the middle nests everyone in the group nearest to them', () => {
  const index = load(MILL);
  // o6 has neither members nor relations, and is listed all the same.
  deepStrictEqual(show(index, 'o1'), [
    'o5 o6<o1 p1<o1 p2<o2+o4 p3<o3 p4<o3 p5<o4', 'o1 o4<o1 o2<o1 o3<o2',
    'o1-o5 o1-p2 o3-o4 p3-p4 p3-p5']);
  deepStrictEqual(show(index, 'o1', { isWide: true })[0],
    'o5 o6<o1 p1<o1 p2<o2+o4 p3<o3 p4<o3 p5<o4 p6+o5 p7');
  // Other middles only name the groups on the cards.
  deepStrictEqual(show(index, 'p3'), ['p3+o3 p4+o3 p5+o4 p6+o5', '', 'p3-p4 p3-p5 p3-p6']);
  deepStrictEqual(show(index, 'o6'), ['', '', '']);
  // Groups inside each other still end, and nobody is lost.
  const circle = load({ ...MILL, o1: belong('o3'), o2: belong('o3', 'o1'), o3: belong('o2') });
  deepStrictEqual(show(circle, 'o1').slice(0, 2), show(index, 'o1').slice(0, 2));
});

test('a folded group keeps the relations of its members apart from its own', () => {
  const index = load(MILL);
  const fold = (id: string, ...folded: string[]) => show(index, id, { folded: new Set(folded) });
  deepStrictEqual(fold('o1', 'o2'), [
    'o2<o1*4 o5 o6<o1 p1<o1 p5<o4', 'o1 o4<o1', 'o1-o2! o1-o5 o2-o4! o2-p5!']);
  // The outer group hides what is folded inside. Relations of the group itself stay as they are.
  deepStrictEqual(fold('o1', 'o3', 'o2'), fold('o1', 'o2'));
  deepStrictEqual(fold('o1', 'o3')[2], 'o1-o5 o1-p2 o3-o4 o3-p5!');
  const hub = buildRelationGraph(index, { center: get(index, 'o1'), folded: new Set(['o1']) });
  deepStrictEqual([hub.hubFoldedCount, hub.groups.map(({ characters, frames }) =>
    [characters.map(({ entry }) => entry.id), frames.length])], [4, [[['o5'], 0]]]);
  strictEqual(layOutGraph(hub.groups, () => [], 'o1').cards.length, 2);
});

test('lines stop at frames, and go around cards and frames that are not theirs', () => {
  const index = load(MILL);
  const scope = { center: get(index, 'o1'), isWide: true };
  const layout = draw(index, scope);
  strictEqual(check(layout), 0);
  deepStrictEqual(draw(index, scope), layout);
  const find = (path: string) => layout.frames.find((frame) => frame.path === path)!;
  const end = layout.lines.find(({ key }) => key === '["o1","o5"]')!.way[0]!;
  const hub = find('o1');
  // The end is right at the border.
  const [outX, outY] = [Math.abs(end.x - hub.x) - hub.width / 2, Math.abs(end.y - hub.y) - hub.height / 2];
  ok(Math.max(outX, outY) > -1 && Math.max(outX, outY) < 5, [outX, outY].join());
  // Someone inside is connected with the border from the inside.
  const inside = layout.lines.find(({ key }) => key === '["o1","p2"]')!.way[0]!;
  ok(crossesBox(hub, inside, inside, 0));
  // Every line belongs to a relation, so belonging to a group draws none.
  deepStrictEqual([layout.lines.length, layout.spokes], [7, []]);

  const card = (x: number, y: number) => ({ x, y, ...CARD });
  const [first, last] = [card(0, 0), card(600, 0)];
  const way = connectBoxes(first, last, [first, card(300, 0), last], [], 3);
  ok(way.length > 2 && way.every((point, position) =>
    !position || !crossesBox(card(300, 0), way[position - 1]!, point, 2)));
  deepStrictEqual(findPart([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], 0.75), { x: 10, y: 5 });
  // The page runs these functions without the rest of the module.
  ok(!/exports|require/.test(GEOMETRY_SCRIPT));
});

test('the whole project can have frames in both arrangements', () => {
  const index = load({ ...MILL, o7: '', p8: belong('o7'), r8: relate('p8', 'p7') });
  // o5 has a single character with a line, and o7 has none at all, so both are only named.
  deepStrictEqual(show(index, undefined, { hasFrames: true }), [
    'o4<o1 o5 p2<o2+o4 p3<o3 p4<o3 p5<o1+o4 p6+o5 p7 p8+o7',
    'o1 o2<o1 o3<o2', 'o1-o5 o1-p2 o3-o4 p3-p4 p3-p5 p3-p6 p5-p7 p7-p8']);
  deepStrictEqual(show(index)[1], '');
  for (const arrangement of ['rings', 'force'] as const) {
    const layout = draw(index, { hasFrames: true }, arrangement);
    strictEqual(check(layout), 0);
    deepStrictEqual(draw(index, { hasFrames: true }, arrangement), layout);
    strictEqual(check(draw(index, {}, 'force')), 0);
  }
});

test('those who know each other are close together', () => {
  const index = load({
    p1: '', p2: '', p3: '', p4: '', p5: '', p6: '',
    r1: relate('p1', 'p2'), r2: relate('p2', 'p3'), r3: relate('p1', 'p3'), r4: relate('p3', 'p4'),
    r5: relate('p4', 'p5'), r6: relate('p5', 'p6'), r7: relate('p4', 'p6'),
  });
  const layout = draw(index, {}, 'force');
  check(layout);
  const find = (path: string) => layout.cards.find((card) => card.path === path)!;
  const measure = (a: string, b: string) => Math.hypot(find(a).x - find(b).x, find(a).y - find(b).y);
  const [first, second] = [['p1', 'p2', 'p3'], ['p4', 'p5', 'p6']] as const;
  // Everyone is nearer to their own side than to anyone but the two in between.
  for (const [own, others] of [[first, second], [second, first]] as const) {
    for (const a of own) {
      const near = Math.max(...own.filter((b) => b !== a).map((b) => measure(a, b)));
      ok(others.every((b) => a + b === 'p3p4' || a + b === 'p4p3' || measure(a, b) > near), a);
    }
  }
});

test('a frame says how many members the limit leaves out', () => {
  const files: Record<string, string> = { o0: '', o1: belong('o0'), o2: belong('o1') };
  for (let position = 0; position < 130; position++) {
    files['p' + position] = belong(position < 80 ? 'o1' : 'o2');
  }
  const index = load(files);
  const graph = buildRelationGraph(index, { center: get(index, 'o0') });
  const [{ characters, frames }] = graph.groups as [(typeof graph.groups)[0]];
  deepStrictEqual([characters.length, graph.characterCount], [MAX_CHARACTERS, 130]);
  strictEqual(frames.length, 3);
  strictEqual(frames.reduce((sum, { omittedCount }) => sum + omittedCount, 0), 30);
});

test('relations that the story position hides are not counted inside', () => {
  const index = load({
    ...MILL, e1: '', e2: 'after: [e1]', r1: relate('p3', 'p4', 'event: e2'), r2: relate('p3', 'p5', 'event: e1'),
  });
  const getTime = createTimeline(index, get(index, 'e1'))!;
  strictEqual(show(index, 'o1', { folded: new Set(['o3']), getTime })[0]!.includes('o3<o2*1'), true);
});

test('a very large project with groups is ready in less than half a second', () => {
  const files: Record<string, string> = {};
  for (let position = 0; position < 200; position++) {
    files['o' + position] = position ? belong('o' + Math.floor((position - 1) / 4)) : '';
  }
  for (let position = 0; position < 3000; position++) {
    files['p' + position] = belong('o' + position % 200);
  }
  for (let position = 0; position < 10000; position++) {
    files['r' + position] = relate(
      (position % 9 ? 'p' : 'o') + position * 7 % (position % 9 ? 3000 : 200), 'p' + (position * 13 + 1) % 3000);
  }
  const index = load(files);
  for (const scope of [{ center: get(index, 'o0') }, { hasFrames: true }]) {
    const start = performance.now();
    const layout = draw(index, scope);
    const time = performance.now() - start;
    ok(time < 500, Math.round(time) + ' ms');
    strictEqual(check(layout), 0);
  }
});
