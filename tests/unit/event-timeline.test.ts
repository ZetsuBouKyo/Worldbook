import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { layOutGroup } from '../../src/editor/timeline-layout';
import { buildEventTimeline } from '../../src/narrative/event-timeline';
import type { TimelineFilter } from '../../src/narrative/event-timeline';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: timeline
language: zh_tw
name_field: title
types:
  event:
    label: 事件
    prefix: evt
    directory: notes
    references:
      after: {target: event, many: true, story_order: true}
      after_earlier_cycle: {target: event, many: true}
      participants: {target: character, many: true}
  character: {label: 角色, prefix: chr, directory: notes}
  storyline: {label: 劇情線, prefix: stl, directory: notes}
  list:
    label: 清單
    prefix: lst
    directory: notes
    references: {chapters: {target: chapter, many: true, reading_order: true}}
  chapter: {label: 篇章, prefix: chp, directory: notes}
`);
const TYPES: Record<string, string> =
  { e: 'event', p: 'character', s: 'storyline', c: 'chapter', l: 'list' };

function load(files: Record<string, string>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({ path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\n${fields}\n---\n` },
      CONFIG)));
}

/** Each group as its layers and links, then the undecided events and those of circles. */
function show(index: ProjectIndex, filter?: TimelineFilter) {
  const { groups, undecided, circles } = buildEventTimeline(index, filter);
  return {
    groups: groups.map(({ layers, links }) => [
      layers.map((layer) => layer.map(({ id }) => id).join('+')).join(' > '),
      links.map(({ earlier, later }) => earlier.id + later.id).sort().join(' '),
    ]),
    undecided: undecided.map(({ id }) => id).join(' '),
    circles: circles.map(({ entry, isInside }) => entry.id + (isInside ? '' : ' after')).join(' '),
  };
}

test('events go in layers, and what follows from other links is left out', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e1]', e4: 'after: [e2, e3, e1, e1]', e5: '',
    e6: '', e7: 'after: [e6]', p1: '',
  });
  deepStrictEqual(show(index), {
    groups: [['e1 > e2+e3 > e4', 'e1e2 e1e3 e2e4 e3e4'], ['e6 > e7', 'e6e7']],
    undecided: 'e5', circles: '',
  });
});

test('filters keep the order across hidden events', () => {
  const index = load({
    p1: '', p2: '', p3: '',
    e1: 'participants: [p1]', e2: 'after: [e1]\nparticipants: [p2]', e3: 'after: [e2]',
    e4: 'after: [e3, e1]\nparticipants: [p1, p2]', e5: 'participants: [p1]',
  });
  deepStrictEqual(show(index, { character: 'p1' }),
    { groups: [['e1 > e4', 'e1e4']], undecided: 'e5', circles: '' });
  deepStrictEqual(show(index, { character: 'p3' }), { groups: [], undecided: '', circles: '' });
  // Nobody can choose a character without events.
  deepStrictEqual(buildEventTimeline(index).characters.map(({ id }) => id), ['p1', 'p2']);
});

test('a storyline brings the events of its scenes, not of the whole chapter', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: '', e5: '', p1: '',
    s1: 'clues:\n  - {in: e4, role: hints}\n  - {in: c2, role: hints}\nrelated: e5',
    s2: '',
    c1: 'scenes:\n  - {events: [e1], plants: [s1]}\n  - {events: [e2]}\n' +
      '  - {events: [e3], pays_off: [s1]}',
    c2: 'scenes:\n  - {events: [e2]}',
    l1: 'chapters: [c1, c2]',
  });
  const { groups, undecided } = show(index, { storyline: 's1' });
  deepStrictEqual(groups, [['e1 > e3', 'e1e3']]);
  ok(undecided.startsWith('e4'));
  strictEqual(undecided.includes('e2'), false);
  deepStrictEqual(buildEventTimeline(index).storylines.map(({ id }) => id), ['s1']);
});

test('circles stay apart, together with what follows them', () => {
  const index = load({
    e1: '', e2: 'after: [e1, e3]', e3: 'after: [e2]', e4: 'after: [e3]', e5: 'after: [e1]',
    e6: 'after: [e6]', e7: 'after_earlier_cycle: [e7]',
  });
  deepStrictEqual(show(index), {
    groups: [['e1 > e5', 'e1e5']], undecided: 'e7', circles: 'e2 e3 e4 after e6',
  });
});

test('cards of a row never overlap, and lines pass beside the cards', () => {
  const index = load({
    e1: '', e2: 'after: [e1]', e3: 'after: [e1]', e4: 'after: [e1]', e5: 'after: [e2]',
    e6: 'after: [e5, e3]', e7: 'after: [e6, e4]',
  });
  const [group] = buildEventTimeline(index).groups;
  const { cards, lines, rows, width } = layOutGroup(group!);
  strictEqual(rows, 5);
  strictEqual(cards.length, 7);
  for (const card of cards) {
    ok(card.x >= 0.5 && card.x + 0.5 <= width + 0.001);
    ok(cards.every((other) =>
      other === card || other.row !== card.row || Math.abs(other.x - card.x) >= 0.999));
    for (const { points } of lines) {
      ok(points.slice(1, -1).every(({ row, x }) =>
        row !== card.row || Math.abs(x - card.x) >= 0.5));
    }
  }
  for (const { points } of lines) {
    points.slice(1).forEach(({ row }, position) => strictEqual(row, points[position]!.row + 1));
  }
});

test('a long story with many side events is arranged quickly', () => {
  const files: Record<string, string> = { p1: '' };
  for (let position = 0; position < 2000; position++) {
    files['e' + position] = (position > 2
      ? `after: [e${position - 1 - position % 3}, e${Math.max(0, position - 40)}]\n` : '') +
      (position % 50 ? '' : 'participants: [p1]');
  }
  const index = load(files);
  const started = performance.now();
  buildEventTimeline(index).groups.forEach(layOutGroup);
  strictEqual(buildEventTimeline(index, { character: 'p1' }).shown, 40);
  const time = performance.now() - started;
  console.log('2,000 events: ' + Math.round(time) + ' ms');
  ok(time < 5000, String(time));
});
