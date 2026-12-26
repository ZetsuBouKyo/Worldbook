import type { SourcePosition } from '../core/entry-parser';
import type { IndexedEntry } from '../core/project-index';

/** The author's statement that one entry comes after another, or belongs to it. */
export interface OrderLink extends SourcePosition {
  /** The entry in which the link is written, when that is not the first one. */
  holder?: IndexedEntry;
  /** The later entry or the member, which holds the statement. */
  from: IndexedEntry;
  field: string;
  to: IndexedEntry;
  /** The first entry is one of several that exclude each other, listed by the second. */
  isBranch?: true;
}

/** Files and not IDs identify entries here, because several files can share an ID. */
export interface EntryGraph {
  /** Links by the entry that holds the statement. */
  before: ReadonlyMap<string, readonly OrderLink[]>;
  /** Links by the entry to which they lead. */
  after: ReadonlyMap<string, readonly OrderLink[]>;
}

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

/** Everyone whom links lead to, nearest first. */
export function follow(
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
