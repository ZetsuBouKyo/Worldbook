import type { IndexedEntry } from '../core/project-index';
import type { EntryGraph, OrderLink } from './entry-graph';

/**
 * The branches to which an entry belongs: for the path of an event where the story divides, the
 * paths of the first events of those lines in which the entry can happen. Nothing is said about
 * a division that does not matter for the entry.
 */
export type Lines = ReadonlyMap<string, ReadonlySet<string>>;

const EVERYWHERE: Lines = new Map();

/** Whether both can happen in the same version of the story. */
export function canMeet(one: Lines, other: Lines): boolean {
  for (const [fork, options] of one) {
    const others = other.get(fork);
    if (others && ![...options].some((option) => others.has(option))) {
      return false;
    }
  }
  return true;
}

/** Whether everything that happens in the first lines is also certain in the second. */
function isWithin(inner: Lines, outer: Lines): boolean {
  return [...outer].every(([fork, options]) => {
    const own = inner.get(fork);
    return own !== undefined && [...own].every((option) => options.has(option));
  });
}

/** What is certain when one of several ways was taken, but not which one. */
function joinWays(ways: readonly Lines[], sizes: ReadonlyMap<string, number>): Lines {
  const result = new Map<string, ReadonlySet<string>>();
  for (const [fork] of ways[0]!) {
    if (ways.every((way) => way.has(fork))) {
      const options = new Set(ways.flatMap((way) => [...way.get(fork)!]));
      // When every line leads here, the division no longer matters.
      if (options.size < sizes.get(fork)!) {
        result.set(fork, options);
      }
    }
  }
  return result;
}

/** What is certain when all of them happened. */
function meet(all: readonly Lines[]): Lines {
  const result = new Map<string, ReadonlySet<string>>();
  for (const lines of all) {
    for (const [fork, options] of lines) {
      const known = result.get(fork);
      const both = known && [...known].filter((option) => options.has(option));
      result.set(fork, both?.length ? new Set(both) : known ?? options);
    }
  }
  return result;
}

/** The order around one entry, in the lines in which that entry happens. */
export interface BranchOrder {
  earlier: Map<string, IndexedEntry>;
  /** What comes later in any case. */
  later: Map<string, IndexedEntry>;
  /** What only comes later if the story takes that line. */
  possible: Map<string, IndexedEntry>;
  /** What belongs to other lines, so it never happens together with the entry. */
  excluded: Map<string, IndexedEntry>;
}

/** Derives the branches of a story from the links that only one of several entries can follow. */
export class StoryBranches {
  private readonly lines = new Map<string, Lines>();
  /** Ways into an entry. All of them count, and each one is a choice between its links. */
  private readonly ways = new Map<string, OrderLink[][]>();
  private readonly entries = new Map<string, IndexedEntry>();
  private readonly sizes = new Map<string, number>();

  /** `levels` go up with the order. Entries without one are part of a circle. */
  constructor(private readonly graph: EntryGraph, levels: ReadonlyMap<string, number>) {
    for (const [fork, links] of graph.after) {
      const options = new Set(links.filter(({ isBranch }) => isBranch).map(({ from }) => from.path));
      if (options.size > 1) {
        this.sizes.set(fork, options.size);
      }
    }
    for (const links of graph.before.values()) {
      for (const { from, to } of links) {
        this.entries.set(from.path, from).set(to.path, to);
      }
    }
    for (const path of [...levels].sort(([, a], [, b]) => a - b).map(([key]) => key)) {
      const links = graph.before.get(path) ?? [];
      const ways = this.groupLinks(links);
      this.ways.set(path, ways);
      this.lines.set(path, meet(ways.map((way) =>
        joinWays(way.map((link) => this.getWay(link)), this.sizes))));
    }
  }

  getLines({ path }: IndexedEntry): Lines {
    return this.lines.get(path) ?? EVERYWHERE;
  }

  compare(entry: IndexedEntry): BranchOrder {
    const own = this.getLines(entry);
    /** Links that are left once the lines of the entry are taken for granted. */
    const listWays = (path: string) =>
      (this.ways.get(path) ?? (this.graph.before.get(path) ?? []).map((link) => [link]))
        .map((way) => {
          const left = way.filter((link) => canMeet(this.getWay(link), own));
          return left.length ? left : way;
        });
    const known = new Map<string, Map<string, IndexedEntry>>();
    const listEarlier = (start: IndexedEntry): Map<string, IndexedEntry> => {
      const result = known.get(start.path) ?? new Map<string, IndexedEntry>();
      if (known.has(start.path)) {
        return result;
      }
      // Set before it is complete, so that a circle ends.
      known.set(start.path, result);
      const queue = [start];
      for (let next = 0; next < queue.length; next++) {
        for (const way of listWays(queue[next]!.path)) {
          if (way.length === 1) {
            const { to } = way[0]!;
            if (!result.has(to.path)) {
              result.set(to.path, to);
              queue.push(to);
            }
            continue;
          }
          // Only what lies on each of the ways is certain.
          const all = way.map(({ to }) => new Map([[to.path, to], ...listEarlier(to)]));
          for (const [path, item] of all[0]!) {
            if (all.every((items) => items.has(path)) && !result.has(path)) {
              result.set(path, item);
            }
          }
        }
      }
      return result;
    };

    const after = new Map<string, IndexedEntry>();
    const queue = [entry];
    for (let next = 0; next < queue.length; next++) {
      for (const { from } of this.graph.after.get(queue[next]!.path) ?? []) {
        if (!after.has(from.path) && canMeet(this.getLines(from), own) &&
            listWays(from.path).some((way) =>
              way.every(({ to }) => to === entry || after.has(to.path)))) {
          after.set(from.path, from);
          queue.push(from);
        }
      }
    }
    const [later, possible] = [new Map<string, IndexedEntry>(), new Map<string, IndexedEntry>()];
    after.forEach((item, path) =>
      (isWithin(own, this.getLines(item)) ? later : possible).set(path, item));
    return {
      earlier: new Map(listEarlier(entry)), later, possible,
      excluded: new Map([...this.entries].filter(([path, item]) =>
        path !== entry.path && !canMeet(this.getLines(item), own))),
    };
  }

  /** The lines in which the story can come along a link. */
  private getWay({ from, to, isBranch }: OrderLink): Lines {
    const lines = this.getLines(to);
    return isBranch && this.sizes.has(to.path)
      ? new Map([...lines, [to.path, new Set([from.path])]]) : lines;
  }

  /** Links from lines that exclude each other are a choice. All others have to be true. */
  private groupLinks(links: readonly OrderLink[]): OrderLink[][] {
    const groups: { link: OrderLink; way: Lines }[][] = [];
    for (const item of links.map((link) => ({ link, way: this.getWay(link) }))) {
      const others = groups.filter((group) =>
        group.some(({ way }) => !canMeet(way, item.way)));
      const joined = [...others.flat(), item];
      others.forEach((group) => groups.splice(groups.indexOf(group), 1));
      groups.push(joined);
    }
    return groups.map((group) => group.map(({ link }) => link));
  }
}
