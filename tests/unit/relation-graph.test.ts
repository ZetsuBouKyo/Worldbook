import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { CARD, layOutGraph, measureLabel } from '../../src/editor/graph-layout';
import type { GraphPoint } from '../../src/editor/graph-geometry';
import type { GraphLayout } from '../../src/editor/graph-layout';
import {
  buildRelationGraph, listCenterTypes, MAX_CHARACTERS, MAX_LINES,
} from '../../src/narrative/relation-graph';
import type { GraphScope, RelationGraph } from '../../src/narrative/relation-graph';
import { createTimeline } from '../../src/narrative/story-position';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: graph
language: zh_tw
name_field: title
types:
  character:
    label: 角色
    prefix: chr
    directory: notes
    references: {countries: {target: country, many: true}, organizations: {target: organization, many: true}}
  country: {label: 國度, prefix: cty, directory: notes}
  organization: {label: 組織, prefix: org, directory: notes}
  crew: {label: 船隊, prefix: crw, directory: notes, references: {sailors: {target: character, many: true}}}
  chapter: {label: 篇章, prefix: chp, directory: notes, references: {characters: {target: character, many: true}}}
  event:
    label: 事件
    prefix: evt
    directory: notes
    references: {participants: {target: character, many: true}, after: {target: event, many: true, story_order: true}}
  novel: {label: 小說, prefix: nov, directory: notes, references: {chapters: {target: chapter, many: true, reading_order: true}}}
  fact: {label: 事實, prefix: fct, directory: notes, references: {event: {target: event}}}
  relationship:
    label: 關係
    prefix: rel
    directory: notes
    references:
      from: {target: character}
      to: {target: character}
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
`);
const TYPES: Record<string, string> = {
  p: 'character', n: 'country', o: 'organization', w: 'crew', c: 'chapter', e: 'event', f: 'fact',
  r: 'relationship',
};

/** The first letter of a name is its type. Text after a dot makes another file with the same ID. */
function load(files: Record<string, string>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([path, fields]) =>
    parseEntryFile({
      path, text: `---\nid: ${path.split('.')[0]}\ntype: ${TYPES[path[0]!]}\n${fields}\n---\n`,
    }, CONFIG)));
}
const relate = (from: string, to: string, rest = '') => `from: ${from}\nto: ${to}\n${rest}`;
const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;

/** Characters of each group with their distance, then the lines with their directions. */
function show({ groups }: RelationGraph): string[] {
  return groups.map(({ characters, lines }) => [
    characters.map(({ entry, distance }) => entry.id + distance).join(' '),
    lines.map(({ ends: [a, b], toFirst, toSecond, relations }) => a.id +
      (toFirst ? '<' : '') + '-' + (toSecond ? '>' : '') + b.id +
      (relations.length > 1 ? '*' + relations.length : '')).sort().join(' '),
  ].join(' | '));
}

const PEOPLE = {
  p1: 'countries: [n1]\norganizations: [o1]', p2: 'countries: [n1]', p3: 'organizations: [o1]',
  p4: '', p5: '', p6: '', p7: '',
  n1: '', o1: '', w1: 'sailors: [p4, p5]', f1: 'event: e1',
  e1: 'participants: [p3]', e2: 'after: [e1]',
  c1: 'characters: [p1]\nscenes:\n  - {events: [e1], mentions: [f1]}',
  r1: relate('p1', 'p2'), r2: relate('p2', 'p1'), r3: relate('p1', 'p2', 'mutual: true'),
  r4: relate('p2', 'p3'), r5: relate('p3', 'p4', 'mutual: true'), r6: relate('p5', 'p6'),
};

test('each kind of middle brings the right characters', () => {
  const index = load(PEOPLE);
  const at = (id?: string, options: GraphScope = {}) => show(buildRelationGraph(index,
    { ...options, ...(id ? { center: get(index, id) } : {}) }));
  deepStrictEqual(listCenterTypes(index),
    ['character', 'country', 'organization', 'crew', 'chapter', 'event']);

  deepStrictEqual(at('p2'), ['p20 p31 p11 | p1<->p2*3 p2->p3']);
  deepStrictEqual(at('p2', { isWide: true }), ['p20 p31 p11 p42 | p1<->p2*3 p2->p3 p3<->p4']);
  deepStrictEqual(at('p7'), ['p70 | ']);
  // Both the entry itself and the characters can name the other side.
  deepStrictEqual(at('n1'), ['p21 p11 | p1<->p2*3']);
  deepStrictEqual(at('o1'), ['p31 p11 | ']);
  deepStrictEqual(at('o1', { isWide: true }), ['p31 p11 p22 p42 | p1<->p2*3 p2->p3 p3<->p4']);
  deepStrictEqual(at('w1'), ['p41 p51 | ']);
  // A chapter adds those who take part in the events of its scenes.
  deepStrictEqual(at('c1'), ['p31 p11 | ']);
  strictEqual(buildRelationGraph(index, { center: get(index, 'n1') }).hub!.id, 'n1');
  strictEqual(buildRelationGraph(index, { center: get(index, 'p1') }).hub, undefined);

  deepStrictEqual(at(), ['p20 p31 p11 p42 | p1<->p2*3 p2->p3 p3<->p4', 'p50 p61 | p5->p6']);
  const { characterCount, lineCount, unrelatedCount } = buildRelationGraph(index);
  deepStrictEqual([characterCount, lineCount, unrelatedCount], [6, 4, 1]);
});

test('relations that cannot be drawn are listed with their cause', () => {
  const index = load({
    p1: '', p2: '', 'p3.a': '', 'p3.b': '', n1: '',
    r1: relate('p1', ''), r2: relate('p1', 'p9'), r3: relate('p3', 'p2'), r4: relate('p2', 'p2'),
    r5: relate('p1', 'n1'), r6: relate('', ''), r7: relate('p1', 'p2'),
    r8: relate('p1', '', 'status: deprecated'), r9: relate('p2', 'p1', 'status: deprecated'),
  });
  const list = (center?: string) => buildRelationGraph(index,
    center ? { center: get(index, center) } : {}).broken
    .map(({ entry, cause }) => entry.id + ' ' + cause);
  const all = ['r1 empty', 'r2 missing', 'r3 repeated', 'r4 same', 'r5 missing', 'r6 empty'];
  deepStrictEqual(list(), all);
  deepStrictEqual(list('p1'), all.slice(0, 5));
  // Deprecated relations are neither drawn nor reported.
  deepStrictEqual(show(buildRelationGraph(index)), ['p10 p21 | p1->p2']);
});

test('the story position decides which relations are shown', () => {
  const index = load({
    p1: '', p2: '', p3: '', p4: '',
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: '',
    r1: relate('p1', 'p2', 'event: e1\nended_by: e2'), r2: relate('p1', 'p2', 'event: e3'),
    r3: relate('p1', 'p3', 'event: e3'), r4: relate('p1', 'p4', 'event: e4'),
  });
  const at = (id: string, showsAll = false) => {
    const graph = buildRelationGraph(index, {
      center: get(index, 'p1'), showsAll, getTime: createTimeline(index, get(index, id))!,
    });
    return [show(graph)[0], graph.hiddenCount, graph.groups[0]!.lines
      .map(({ relations }) => relations.map(({ state }) => state!.state).join('+')).sort().join(' ')];
  };
  deepStrictEqual(at('e1'), ['p10 p21 p41 | p1->p2 p1->p4', 2, 'active undecided']);
  deepStrictEqual(at('e2'), ['p10 p21 p41 | p1->p2 p1->p4', 2, 'active undecided']);
  deepStrictEqual(at('e3'), ['p10 p21 p31 p41 | p1->p2 p1->p3 p1->p4', 1, 'active active undecided']);
  deepStrictEqual(at('e1', true),
    ['p10 p21 p31 p41 | p1->p2*2 p1->p3 p1->p4', 0, 'active+later later undecided']);
  strictEqual(buildRelationGraph(index).groups[0]!.lines[0]!.relations[0]!.state, undefined);
});

test('the limits keep what is near and well connected, and count the rest', () => {
  const people = Array.from({ length: 130 }, (_, position) => 'p' + position);
  const files: Record<string, string> = Object.fromEntries(people.map((id) => [id, '']));
  let count = 0;
  const add = (a: number, b: number) => { files['r' + count++] = relate(people[a]!, people[b]!); };
  // Everyone knows the first one, and the last forty also know many others.
  people.forEach((_, position) => position && add(0, position));
  for (let a = 90; a < 130; a++) {
    for (let b = a + 1; b < 130; b += 2) {
      add(a, b);
    }
  }
  const index = load(files);
  const graph = buildRelationGraph(index, { center: get(index, 'p0') });
  const [{ characters, lines }] = graph.groups as [RelationGraph['groups'][0]];
  deepStrictEqual([characters.length, lines.length], [MAX_CHARACTERS, MAX_LINES]);
  deepStrictEqual([graph.characterCount, graph.lineCount], [130, count]);
  strictEqual(characters[0]!.entry.id, 'p0');
  const shown = new Set(characters.map(({ entry }) => entry.id));
  ok(people.slice(90).every((id) => shown.has(id)));
  // Nobody loses the line that explains why they are shown.
  ok(characters.slice(1).every(({ entry }) => lines.some(({ ends }) =>
    ends.includes(entry) && ends.includes(characters[0]!.entry))));
  checkLayout(layOutGraph(graph.groups, () => ['師徒', '1']));
});

function checkLayout({ width, height, cards, lines }: GraphLayout): void {
  const box = (item: { x: number; y: number }, w: number, h: number) =>
    ({ left: item.x - w / 2, right: item.x + w / 2, top: item.y - h / 2, bottom: item.y + h / 2 });
  const boxes = [
    ...cards.map((card) => box(card, CARD.width, CARD.height)),
    ...lines.flatMap(({ label }) => label ? [box(label, measureLabel(label.text), 16)] : []),
  ];
  boxes.forEach((a, position) => {
    ok(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height);
    ok(boxes.slice(position + 1).every((b) =>
      a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  });
}

test('cards and labels never overlap, and equal data gives equal places', () => {
  const shapes: Record<string, [number, (n: number) => [number, number][]]> = {
    chain: [30, (n) => Array.from({ length: n - 1 }, (_, i) => [i, i + 1])],
    star: [60, (n) => Array.from({ length: n - 1 }, (_, i) => [0, i + 1])],
    pairs: [40, (n) => Array.from({ length: n / 2 }, (_, i) => [2 * i, 2 * i + 1])],
    web: [90, (n) => Array.from({ length: 2 * n }, (_, i) => [i * 7 % n, (i * 13 + 1) % n])],
  };
  for (const [count, connect] of Object.values(shapes)) {
    const files: Record<string, string> = {};
    for (let position = 0; position < count; position++) {
      files['p' + position] = position % 3 ? '' : 'countries: [n1]';
    }
    connect(count).filter(([a, b]) => a !== b).forEach(([a, b], position) => {
      files['r' + position] = relate('p' + a, 'p' + b);
    });
    const index = load({ ...files, n1: '' });
    for (const center of [undefined, get(index, 'n1'), get(index, 'p0')]) {
      const draw = () => {
        const { groups, hub } = buildRelationGraph(index, { ...(center ? { center } : {}), isWide: true });
        return layOutGraph(groups, () => ['信任、師徒', '2'], hub?.path);
      };
      const layout = draw();
      checkLayout(layout);
      deepStrictEqual(draw(), layout);
      strictEqual(layout.spokes.length > 0, center?.id === 'n1');
    }
  }
  // A country without characters still shows itself.
  const empty = load({ n1: '' });
  const { groups, hub } = buildRelationGraph(empty, { center: get(empty, 'n1') });
  deepStrictEqual(layOutGraph(groups, () => [], hub!.path).cards.map(({ path }) => path), ['n1']);
});

test('a line does not pass behind a card that it has nothing to do with', () => {
  // The last two know each other and stand in the second ring, with the middle between them.
  const index = load({
    p0: '', p1: '', p2: '', p3: '', p4: '', p5: '', p6: '',
    r1: relate('p0', 'p1'), r2: relate('p0', 'p2'), r3: relate('p0', 'p3'), r4: relate('p0', 'p4'),
    r5: relate('p1', 'p5'), r6: relate('p1', 'p6'), r7: relate('p5', 'p6'),
  });
  const { cards, lines } = layOutGraph(
    buildRelationGraph(index, { center: get(index, 'p0'), isWide: true }).groups, () => []);
  for (const { way, key } of lines) {
    const [from, to] = way as [GraphPoint, GraphPoint];
    strictEqual(way.length, 2);
    const ends = JSON.parse(key) as string[];
    for (const { path, x, y } of cards.filter((card) => !ends.includes(card.path))) {
      for (let part = 0; part <= 1; part += 0.02) {
        const [dx, dy] = [from.x + (to.x - from.x) * part - x, from.y + (to.y - from.y) * part - y];
        ok(Math.abs(dx) > CARD.width / 2 || Math.abs(dy) > CARD.height / 2, key + ' ' + path);
      }
    }
  }
});

test('a very large project is ready in less than half a second', () => {
  const files: Record<string, string> = {};
  for (let position = 0; position < 3000; position++) {
    files['p' + position] = '';
  }
  for (let position = 0; position < 10000; position++) {
    files['r' + position] = relate('p' + position * 7 % 3000, 'p' + (position * 13 + 1) % 3000);
  }
  const index = load(files);
  const start = performance.now();
  const { groups, characterCount } = buildRelationGraph(index);
  layOutGraph(groups, () => ['師徒', '1']);
  const time = performance.now() - start;
  strictEqual(characterCount, 3000);
  ok(time < 500, Math.round(time) + ' ms');
});
