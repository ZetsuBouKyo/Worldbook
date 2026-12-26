import { acceptsType } from '../core/project-config';
import { listUndeclaredReferences } from '../core/project-index';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { getOrderPlace, isEarlier, isInOrderCircle, listSkippedLinks } from './story-order';
import { listClues } from './storylines';

/** IDs that the shown events have to belong to. */
export interface TimelineFilter {
  character?: string;
  storyline?: string;
}

export interface TimelineLink {
  earlier: IndexedEntry;
  later: IndexedEntry;
  /** The later one is one of several of which only one happens. */
  isBranch?: true;
}

/** Events that are connected with each other. Nothing compares them with other groups. */
export interface TimelineGroup {
  /** From early to late. Events of one layer have no certain order. */
  layers: IndexedEntry[][];
  /** Without links that follow from others. */
  links: TimelineLink[];
  /** Where a loop leads from its end back to its start, which the order leaves out. */
  loops: TimelineLink[];
}

export interface EventTimeline {
  total: number;
  shown: number;
  groups: TimelineGroup[];
  /** Events that nothing connects with another shown event. */
  undecided: IndexedEntry[];
  /** Events inside a circle, and those after one, whose place is not reliable either. */
  circles: { entry: IndexedEntry; isInside: boolean }[];
  /** Characters and storylines that belong to at least one event. */
  characters: IndexedEntry[];
  storylines: IndexedEntry[];
}

/** Lists the characters in the declared fields of an event. */
export function listParticipants(index: ProjectIndex, event: IndexedEntry): IndexedEntry[] {
  return [...new Set(event.references
    .filter((reference) => acceptsType(reference, 'character'))
    .flatMap(({ target, also, values }) =>
      values.flatMap(({ id }) => resolveId(index, { id, target, also })))
    .filter(({ type }) => type === 'character'))];
}

/**
 * Lists the events of a storyline: those that it names, that hold one of its clues, or that a
 * scene with one of its clues shows. A whole chapter would bring in events of other storylines.
 */
export function listStorylineEvents(index: ProjectIndex, storyline: IndexedEntry): IndexedEntry[] {
  const ids = [
    ...storyline.references.flatMap(({ values }) => values),
    ...listUndeclaredReferences(index, storyline),
    ...listClues(index, storyline).flatMap(({ scene }) => scene?.events ?? []),
  ];
  return [...new Set([
    ...ids.flatMap(({ id }) => resolveId(index, { id })),
    ...listClues(index, storyline).map(({ entry }) => entry),
  ])].filter(({ type }) => type === 'event');
}

/** Finds the shown events right before each event, passing over the hidden ones. */
function linkEvents(index: ProjectIndex, events: readonly IndexedEntry[]): TimelineLink[] {
  const isShown = new Set(events);
  return events.flatMap((later) => {
    const nearest: IndexedEntry[] = [];
    const seen = new Set<IndexedEntry>([later]);
    const queue = [later];
    for (let next = 0; next < queue.length; next++) {
      for (const earlier of getOrderPlace(index, queue[next]!)?.earlier ?? []) {
        if (!seen.has(earlier)) {
          seen.add(earlier);
          (isShown.has(earlier) ? nearest : queue).push(earlier);
        }
      }
    }
    const options = getOrderPlace(index, later)?.forks ?? [];
    return nearest
      .filter((earlier) => !nearest.some((other) => isEarlier(index, earlier, other)))
      .map((earlier) =>
        ({ earlier, later, ...(options.includes(earlier) ? { isBranch: true as const } : {}) }));
  });
}

/** `events` go from early to late, so that each layer is known before it is needed. */
function groupEvents(
  events: readonly IndexedEntry[], links: readonly TimelineLink[], loops: readonly TimelineLink[],
): TimelineGroup[] {
  const before = new Map<IndexedEntry, IndexedEntry[]>();
  const neighbors = new Map<IndexedEntry, IndexedEntry[]>(events.map((entry) => [entry, []]));
  for (const { earlier, later } of links) {
    before.set(later, [...before.get(later) ?? [], earlier]);
    neighbors.get(later)!.push(earlier);
    neighbors.get(earlier)!.push(later);
  }
  for (const { earlier, later } of loops) {
    neighbors.get(later)!.push(earlier);
    neighbors.get(earlier)!.push(later);
  }
  const layerOf = new Map<IndexedEntry, number>();
  for (const entry of events) {
    layerOf.set(entry, (before.get(entry) ?? [])
      .reduce((layer, earlier) => Math.max(layer, layerOf.get(earlier)! + 1), 0));
  }
  const groupOf = new Map<IndexedEntry, TimelineGroup>();
  const groups: TimelineGroup[] = [];
  for (const start of events) {
    if (groupOf.has(start)) {
      continue;
    }
    const group: TimelineGroup = { layers: [], links: [], loops: [] };
    groups.push(group);
    groupOf.set(start, group);
    const queue = [start];
    for (let next = 0; next < queue.length; next++) {
      for (const other of neighbors.get(queue[next]!)!) {
        if (!groupOf.has(other)) {
          groupOf.set(other, group);
          queue.push(other);
        }
      }
    }
  }
  for (const entry of events) {
    const { layers } = groupOf.get(entry)!;
    const layer = layerOf.get(entry)!;
    while (layers.length <= layer) {
      layers.push([]);
    }
    layers[layer]!.push(entry);
  }
  links.forEach((link) => groupOf.get(link.later)!.links.push(link));
  loops.forEach((link) => groupOf.get(link.later)!.loops.push(link));
  return groups;
}

/** Arranges the events by what the authors wrote down. What nothing decides stays apart. */
export function buildEventTimeline(
  index: ProjectIndex, filter: TimelineFilter = {},
): EventTimeline {
  const events = index.entries.filter(({ type }) => type === 'event');
  const participants = new Map(events.map((event) => [event, listParticipants(index, event)]));
  const storylines = index.entries.filter(({ type }) => type === 'storyline')
    .map((storyline) => ({ storyline, events: new Set(listStorylineEvents(index, storyline)) }))
    .filter((item) => item.events.size);
  const shown = events.filter((event) =>
    (!filter.character || participants.get(event)!.some(({ id }) => id === filter.character)) &&
    (!filter.storyline || storylines.some((item) =>
      item.storyline.id === filter.storyline && item.events.has(event))));
  const placed = shown.flatMap((entry) => {
    const place = getOrderPlace(index, entry);
    return place ? [{ entry, level: place.level }] : [];
  }).sort((a, b) => a.level - b.level).map(({ entry }) => entry);
  const isPlaced = new Set(placed);
  const links = linkEvents(index, placed);
  const loops = listSkippedLinks(index)
    .filter(({ from, to }) => from !== to && isPlaced.has(from) && isPlaced.has(to))
    .map(({ from, to }) => ({ earlier: to, later: from }));
  const isLinked = new Set([...links, ...loops].flatMap(({ earlier, later }) => [earlier, later]));
  const people = new Set([...participants.values()].flat());
  const count = ({ layers }: TimelineGroup) => layers.reduce((sum, { length }) => sum + length, 0);
  return {
    total: events.length,
    shown: shown.length,
    groups: groupEvents(placed.filter((entry) => isLinked.has(entry)), links, loops)
      .sort((a, b) => count(b) - count(a)),
    undecided: shown.filter((entry) => isPlaced.has(entry) && !isLinked.has(entry)),
    circles: shown.filter((entry) => !isPlaced.has(entry))
      .map((entry) => ({ entry, isInside: isInOrderCircle(index, entry) })),
    characters: index.entries.filter((entry) => people.has(entry)),
    storylines: storylines.map(({ storyline }) => storyline),
  };
}
