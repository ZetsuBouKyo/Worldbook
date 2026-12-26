import type { SourcePosition } from '../core/entry-parser';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';

/** The author's statement that one entry comes after another, or belongs to it. */
export interface OrderLink extends SourcePosition {
  /** The later entry or the member, which holds the statement. */
  from: IndexedEntry;
  field: string;
  to: IndexedEntry;
}

export interface StoryOrder {
  /** Nearest first. */
  earlier: IndexedEntry[];
  later: IndexedEntry[];
  /** Entries of the same type that nothing compares with this one. */
  undecided: IndexedEntry[];
}

/** Files and not IDs identify entries here, because several files can share an ID. */
export interface EntryGraph {
  /** Links by the entry that holds the statement. */
  before: ReadonlyMap<string, readonly OrderLink[]>;
  /** Links by the entry to which they lead. */
  after: ReadonlyMap<string, readonly OrderLink[]>;
}

const cache = new WeakMap<ProjectIndex, EntryGraph>();
const levels = new WeakMap<EntryGraph, ReadonlyMap<string, number>>();

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const values = map.get(key);
  if (values) {
    values.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function linkEntries(links: readonly OrderLink[]): EntryGraph {
  const before = new Map<string, OrderLink[]>();
  const after = new Map<string, OrderLink[]>();
  for (const link of links) {
    push(before, link.from.path, link);
    push(after, link.to.path, link);
  }
  return { before, after };
}

function getGraph(index: ProjectIndex): EntryGraph {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const fields = new Map(index.config.types.map(({ key, references }) =>
    [key, new Set(references.filter((item) => item.isStoryOrder).map(({ field }) => field))]));
  const links: OrderLink[] = [];
  for (const from of index.entries) {
    for (const { field, target, values } of from.references) {
      if (!fields.get(from.type ?? '')?.has(field)) {
        continue;
      }
      for (const { id, line, column } of values) {
        for (const to of resolveId(index, { id, target })) {
          if (to.type === from.type) {
            links.push({ from, field, to, line, column });
          }
        }
      }
    }
  }
  const graph = linkEntries(links);
  cache.set(index, graph);
  return graph;
}

export function hasStoryOrder(index: ProjectIndex, type: string | undefined): boolean {
  return index.config.types.some(({ key, references }) =>
    key === type && references.some(({ isStoryOrder }) => isStoryOrder));
}

function follow(
  links: ReadonlyMap<string, readonly OrderLink[]>, start: IndexedEntry, end: 'from' | 'to',
): Map<string, IndexedEntry> {
  const found = new Map<string, IndexedEntry>();
  const queue = [start];
  for (let next = 0; next < queue.length; next++) {
    for (const link of links.get(queue[next]!.path) ?? []) {
      if (!found.has(link[end].path)) {
        found.set(link[end].path, link[end]);
        queue.push(link[end]);
      }
    }
  }
  return found;
}

/** Lists what certainly happens earlier or later, using only what the authors wrote down. */
export function compareStoryOrder(
  index: ProjectIndex, entry: IndexedEntry,
): Omit<StoryOrder, 'undecided'> {
  const { before, after } = getGraph(index);
  const earlier = follow(before, entry, 'to');
  const later = follow(after, entry, 'from');
  // Inside a circle an entry is both earlier and later, so nothing is certain about it.
  const isSure = (sure: ReadonlyMap<string, IndexedEntry>, other: typeof sure) =>
    [...sure.values()].filter(({ path }) => path !== entry.path && !other.has(path));
  return { earlier: isSure(earlier, later), later: isSure(later, earlier) };
}

/** Counts the longest way back from each entry. Entries that depend on a circle have no level. */
function getLevels(graph: EntryGraph): ReadonlyMap<string, number> {
  const known = levels.get(graph);
  if (known) {
    return known;
  }
  const result = new Map<string, number>();
  const open = new Map([...graph.before].map(([path, links]) => [path, links.length]));
  const queue = [...graph.after.keys()].filter((path) => !open.has(path));
  for (let next = 0; next < queue.length; next++) {
    const path = queue[next]!;
    const links = graph.before.get(path) ?? [];
    result.set(path, links.reduce((level, { to }) => Math.max(level, result.get(to.path)! + 1), 0));
    for (const { from } of graph.after.get(path) ?? []) {
      const count = open.get(from.path)! - 1;
      open.set(from.path, count);
      if (!count) {
        queue.push(from.path);
      }
    }
  }
  levels.set(graph, result);
  return result;
}

/** What the author wrote directly before an entry, and how far it is from the start of the story. */
export interface OrderPlace {
  level: number;
  earlier: IndexedEntry[];
}

/** Undefined when the entry is part of a circle or follows one, so that no place is reliable. */
export function getOrderPlace(index: ProjectIndex, entry: IndexedEntry): OrderPlace | undefined {
  const graph = getGraph(index);
  const links = graph.before.get(entry.path);
  const level = links ? getLevels(graph).get(entry.path) : 0;
  return level === undefined
    ? undefined
    : { level, earlier: [...new Set((links ?? []).map(({ to }) => to))] };
}

/** Whether an entry would have to happen before itself. */
export function isInOrderCircle(index: ProjectIndex, entry: IndexedEntry): boolean {
  return follow(getGraph(index).before, entry, 'to').has(entry.path);
}

/** Whether one entry certainly happens before another. Fast enough to ask for every entry. */
export function isEarlier(index: ProjectIndex, first: IndexedEntry, second: IndexedEntry): boolean {
  const graph = getGraph(index);
  const known = getLevels(graph);
  const level = known.get(first.path);
  // A circle on the way back has its own message, and nothing after it is reliable.
  if (level === undefined || !known.has(second.path)) {
    return false;
  }
  const seen = new Set([second.path]);
  const queue = [second.path];
  for (let next = 0; next < queue.length; next++) {
    for (const { to: { path } } of graph.before.get(queue[next]!) ?? []) {
      if (path === first.path) {
        return true;
      }
      // Only what has a higher level can still lead back to the first entry.
      if (!seen.has(path) && known.get(path)! > level) {
        seen.add(path);
        queue.push(path);
      }
    }
  }
  return false;
}

/** Compares an entry with all others of its type. */
export function findStoryOrder(index: ProjectIndex, entry: IndexedEntry): StoryOrder {
  const result = compareStoryOrder(index, entry);
  const compared = new Set([...result.earlier, ...result.later, entry]);
  return {
    ...result,
    undecided: index.entries.filter((other) => other.type === entry.type && !compared.has(other)),
  };
}

/** Shortest way back to the start, if there is one. */
function findCircle(
  graph: EntryGraph, start: IndexedEntry, isDone: (path: string) => boolean,
): OrderLink[] | undefined {
  const cameBy = new Map<string, OrderLink | undefined>([[start.path, undefined]]);
  const queue = [start.path];
  for (let next = 0; next < queue.length; next++) {
    for (const link of graph.before.get(queue[next]!) ?? []) {
      const { path } = link.to;
      if (path === start.path) {
        const circle = [link];
        for (let step = cameBy.get(link.from.path); step; step = cameBy.get(step.from.path)) {
          circle.unshift(step);
        }
        return circle;
      }
      if (!cameBy.has(path) && !isDone(path)) {
        cameBy.set(path, link);
        queue.push(path);
      }
    }
  }
  return undefined;
}

/** Removes, one by one, the entries that lead nowhere in one direction. */
function trim(
  entries: readonly IndexedEntry[],
  links: ReadonlyMap<string, readonly OrderLink[]>,
  back: ReadonlyMap<string, readonly OrderLink[]>,
  end: 'from' | 'to',
): IndexedEntry[] {
  const isIn = new Set(entries.map(({ path }) => path));
  const start = end === 'to' ? 'from' : 'to';
  const open = new Map(entries.map(({ path }) =>
    [path, (links.get(path) ?? []).filter((link) => isIn.has(link[end].path)).length]));
  const queue = entries.filter(({ path }) => !open.get(path)).map(({ path }) => path);
  for (let next = 0; next < queue.length; next++) {
    isIn.delete(queue[next]!);
    for (const link of back.get(queue[next]!) ?? []) {
      const { path } = link[start];
      const count = open.get(path);
      if (count) {
        open.set(path, count - 1);
        if (count === 1) {
          queue.push(path);
        }
      }
    }
  }
  return entries.filter(({ path }) => isIn.has(path));
}

/** Lists circles, in which every entry leads back to itself. */
export function findCircles(
  entries: readonly IndexedEntry[], graph: EntryGraph,
): OrderLink[][] {
  // What has no earlier or no later entry cannot be part of a circle, so a long and correct
  // story costs a single pass.
  const rest = trim(trim(entries, graph.before, graph.after, 'to'),
    graph.after, graph.before, 'from');
  const open = new Set(rest.map(({ path }) => path));
  const circles: OrderLink[][] = [];
  const done = new Set<string>();
  for (const entry of rest) {
    if (!done.has(entry.path)) {
      const circle = findCircle(graph, entry, (path) => !open.has(path));
      circle?.forEach(({ from }) => done.add(from.path));
      if (circle) {
        circles.push(circle);
      }
    }
  }
  return circles;
}

/** Lists circles, in which every entry would have to happen after itself. */
export function findOrderCircles(index: ProjectIndex): OrderLink[][] {
  return findCircles(index.entries, getGraph(index));
}
