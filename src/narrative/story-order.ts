import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { StoryBranches } from './branches';
import { findCircles, follow, linkEntries } from './entry-graph';
import type { EntryGraph, OrderLink } from './entry-graph';
import { openLoops } from './loops';
import type { OpenedLoops } from './loops';

export interface StoryOrder {
  /** Nearest first. */
  earlier: IndexedEntry[];
  later: IndexedEntry[];
  /** What only happens later in some of the lines into which the story still divides. */
  possible: IndexedEntry[];
  /** What never happens together with this entry. */
  excluded: IndexedEntry[];
  /** Entries of the same type that nothing compares with this one. */
  undecided: IndexedEntry[];
}

interface Story extends Pick<OpenedLoops, 'skipped' | 'unused'> {
  graph: EntryGraph;
  /** Missing when the story never divides. */
  branches?: StoryBranches;
}

const cache = new WeakMap<ProjectIndex, Story>();
const levels = new WeakMap<EntryGraph, ReadonlyMap<string, number>>();

function getStory(index: ProjectIndex): Story {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const fields = new Map(index.config.types.map(({ key, references }) => [key, new Map(references
    .filter((item) => item.isStoryOrder || item.isExclusive).map((item) => [item.field, item]))]));
  const written: OrderLink[] = [];
  for (const from of index.entries) {
    for (const { field, target, values } of from.references) {
      const settings = fields.get(from.type ?? '')?.get(field);
      if (!settings) {
        continue;
      }
      for (const { id, line, column } of values) {
        for (const to of resolveId(index, { id, target })) {
          if (to.type === from.type) {
            // The entry where the story divides comes before all that it lists.
            written.push(settings.isExclusive
              ? { from: to, field, to: from, line, column, holder: from, isBranch: true }
              : { from, field, to, line, column });
          }
        }
      }
    }
  }
  const { links, skipped, unused } =
    openLoops(written, index.entries.filter(({ loopStart }) => loopStart));
  const graph = linkEntries(links);
  const story: Story = {
    graph, skipped, unused, ...(links.some(({ isBranch }) => isBranch)
      ? { branches: new StoryBranches(graph, getLevels(graph)) } : {}),
  };
  cache.set(index, story);
  return story;
}

const getGraph = (index: ProjectIndex) => getStory(index).graph;

/** The links that lead from inside a loop back to its marked start. */
export function listSkippedLinks(index: ProjectIndex): readonly OrderLink[] {
  return getStory(index).skipped;
}

/** Entries that the author marked as the start of a loop, although none leads through them. */
export function listUnusedLoopStarts(index: ProjectIndex): readonly IndexedEntry[] {
  return getStory(index).unused;
}

export function hasStoryOrder(index: ProjectIndex, type: string | undefined): boolean {
  return index.config.types.some(({ key, references }) =>
    key === type && references.some(({ isStoryOrder }) => isStoryOrder));
}

/** Lists what certainly happens earlier or later, using only what the authors wrote down. */
export function compareStoryOrder(
  index: ProjectIndex, entry: IndexedEntry,
): Omit<StoryOrder, 'undecided'> {
  const { graph: { before, after }, branches } = getStory(index);
  const { earlier, later, possible, excluded } = branches?.compare(entry) ?? {
    earlier: follow(before, entry, 'to'), later: follow(after, entry, 'from'),
    possible: new Map<string, IndexedEntry>(), excluded: new Map<string, IndexedEntry>(),
  };
  // Inside a circle an entry is both earlier and later, so nothing is certain about it.
  const isSure = (sure: ReadonlyMap<string, IndexedEntry>, other: typeof sure) =>
    [...sure.values()].filter(({ path }) => path !== entry.path && !other.has(path));
  return {
    earlier: isSure(earlier, new Map([...later, ...possible])), later: isSure(later, earlier),
    possible: isSure(possible, earlier), excluded: [...excluded.values()],
  };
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
  /** Those of them that list the entry as one of several of which only one happens. */
  forks: IndexedEntry[];
}

/** Undefined when the entry is part of a circle or follows one, so that no place is reliable. */
export function getOrderPlace(index: ProjectIndex, entry: IndexedEntry): OrderPlace | undefined {
  const graph = getGraph(index);
  const links = graph.before.get(entry.path);
  const level = links ? getLevels(graph).get(entry.path) : 0;
  return level === undefined
    ? undefined
    : {
        level, earlier: [...new Set((links ?? []).map(({ to }) => to))],
        forks: (links ?? []).filter(({ isBranch }) => isBranch).map(({ to }) => to),
      };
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
  const compared = new Set([...Object.values(result).flat(), entry]);
  return {
    ...result,
    undecided: index.entries.filter((other) => other.type === entry.type && !compared.has(other)),
  };
}

/** Lists circles, in which every entry would have to happen after itself. */
export function findOrderCircles(index: ProjectIndex): OrderLink[][] {
  return findCircles(index.entries, getGraph(index));
}
