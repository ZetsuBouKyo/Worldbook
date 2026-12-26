import type { ReferenceValue } from '../core/entry-parser';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';

/** Whether readers have seen a chapter when they first enter another one. */
export type Seen = 'always' | 'maybe' | 'never';

/** One list that contains the chapter. Each list is a separate way to arrive. */
export interface Reading {
  /** Entry that holds the list. Missing when no list contains the chapter. */
  list?: IndexedEntry;
  getSeen(chapter: IndexedEntry): Seen;
  /** Whether every way leads through one of the chapters, whichever it is. */
  hasSeenAny(chapters: readonly IndexedEntry[]): boolean;
}

/** Chapters that wait for each other, so that readers can never enter any of them. */
export interface Deadlock {
  chapters: IndexedEntry[];
  /** Condition in the first chapter. */
  place: ReferenceValue;
}

/** Readers must have been through at least `count` of the options. */
interface Condition {
  options: number[];
  count: number;
  /** Where it is written. Missing when it comes from the place in a list. */
  place?: ReferenceValue;
}

interface Way {
  list?: IndexedEntry;
  conditions: Condition[];
}

/** A set of chapters, one bit each, because a long work compares every pair. */
type Chapters = Uint32Array;

const has = (set: Chapters, chapter: number) =>
  (set[chapter >>> 5]! & 1 << (chapter & 31)) !== 0;

const add = (set: Chapters, chapter: number) => {
  set[chapter >>> 5]! |= 1 << (chapter & 31);
};

class ReadingOrder {
  readonly chapters: IndexedEntry[];
  private readonly positions: Map<string, number>;
  /** Every list is a way to arrive. A chapter without a list has a single way. */
  private readonly ways: Way[][];
  /** Chapters that readers have certainly been through. Everything, if they never arrive. */
  private readonly certain: Chapters[];
  /** Chapters with a condition that names each chapter. */
  private readonly dependents: number[][];

  constructor(private readonly index: ProjectIndex) {
    this.chapters = index.entries.filter(({ story }) => story);
    this.positions = new Map(this.chapters.map(({ path }, position) => [path, position]));
    this.ways = this.listWays();
    this.dependents = this.chapters.map(() => []);
    this.ways.forEach((ways, chapter) => ways.forEach(({ conditions }) =>
      conditions.forEach(({ options }) =>
        options.forEach((option) => this.dependents[option]!.push(chapter)))));
    this.certain = this.chapters.map(() => this.createSet(true));
    this.calculate();
  }

  getReadings(chapter: IndexedEntry): Reading[] {
    const position = this.positions.get(chapter.path);
    if (position === undefined || this.isBlocked(position)) {
      return [];
    }
    return this.ways[position]!.map(({ list, conditions }) => {
      const certain = this.combine(position, conditions);
      return {
        ...(list ? { list } : {}),
        getSeen: (other) => {
          const at = this.positions.get(other.path);
          if (at === undefined) {
            return 'maybe';
          }
          return has(certain, at)
            ? 'always'
            : at === position || has(this.certain[at]!, position) ? 'never' : 'maybe';
        },
        hasSeenAny: (others) => {
          const isTarget = new Set(others.flatMap(({ path }) => this.positions.get(path) ?? []));
          // For a single chapter, `getSeen` already knows it.
          return isTarget.size > 1 && this.leadsThrough(
            position, conditions, isTarget, this.listAlwaysThrough(isTarget));
        },
      };
    });
  }

  findDeadlocks(): Deadlock[] {
    const done = new Set<number>();
    const deadlocks: Deadlock[] = [];
    this.chapters.forEach((_, start) => {
      const path: number[] = [];
      let at: number | undefined = start;
      while (at !== undefined && this.isBlocked(at) && !done.has(at)) {
        done.add(at);
        path.push(at);
        at = this.findBlocking(at);
      }
      const from = at === undefined ? -1 : path.indexOf(at);
      if (from === -1) {
        // Only waits for a circle that is already listed.
        return;
      }
      const circle = path.slice(from);
      // The author can only change a written condition, so start the circle there.
      const first = circle.findIndex((chapter) => this.getBlockingPlace(chapter));
      const place = this.getBlockingPlace(circle[first] ?? -1);
      if (place) {
        deadlocks.push({
          place,
          chapters: [...circle.slice(first), ...circle.slice(0, first)]
            .map((chapter) => this.chapters[chapter]!),
        });
      }
    });
    return deadlocks;
  }

  private createSet(isFull = false): Chapters {
    return new Uint32Array((this.chapters.length + 31) >>> 5).fill(isFull ? 0xffffffff : 0);
  }

  /** Before readers enter a chapter for the first time, they cannot have been through it. */
  private isBlocked(chapter: number): boolean {
    return has(this.certain[chapter]!, chapter);
  }

  /** A missing or duplicate ID has its own message, so it does not affect the result here. */
  private find(id: string): number | undefined {
    const matches = resolveId(this.index, { id });
    return matches.length === 1 ? this.positions.get(matches[0]!.path) : undefined;
  }

  private listWays(): Way[][] {
    const written = this.chapters.map(({ story }) => story!.unlock.flatMap((rule): Condition[] => {
      const options = [...new Set(rule.options.flatMap(({ id }) => this.find(id) ?? []))];
      // Each option that cannot be found may be the one that readers chose.
      const count = rule.count - (rule.options.length - options.length);
      return count > 0 ? [{ options, count, place: rule.options[0]! }] : [];
    }));
    const ways: Way[][] = this.chapters.map(() => []);
    for (const list of this.index.entries) {
      const fields = this.index.config.types.find(({ key }) => key === list.type)?.references
        .filter(({ isReadingOrder }) => isReadingOrder) ?? [];
      for (const { field } of fields) {
        const values = list.references.find((item) => item.field === field)!.values;
        const chapters = new Set(values.flatMap(({ id }) => this.find(id) ?? []));
        let previous: number | undefined;
        for (const chapter of chapters) {
          ways[chapter]!.push({
            list,
            conditions: [
              ...(previous === undefined ? [] : [{ options: [previous], count: 1 }]),
              ...written[chapter]!,
            ],
          });
          previous = chapter;
        }
      }
    }
    ways.forEach((known, chapter) => {
      if (!known.length) {
        known.push({ conditions: written[chapter]! });
      }
    });
    return ways;
  }

  /** What is certain once every condition is met, however readers choose. */
  private combine(chapter: number, conditions: readonly Condition[]): Chapters {
    const result = this.createSet();
    for (const { options, count } of conditions) {
      // Readers skip `spare` options, so a chapter is certain if more options lead through it.
      const spare = options.length - count;
      const possible = options.filter((option) => !has(this.certain[option]!, chapter) &&
        option !== chapter);
      const needed = spare + 1 - (options.length - possible.length);
      if (needed <= 0) {
        return this.createSet(true);
      }
      const throughs = possible.map((option) => {
        const through = this.certain[option]!.slice();
        add(through, option);
        return through;
      });
      for (let word = 0; word < result.length; word++) {
        result[word]! |= countWord(throughs, word, needed);
      }
    }
    return result;
  }

  /** Whether the conditions of a chapter cannot be met without one of the targets. */
  private leadsThrough(
    chapter: number, conditions: readonly Condition[], targets: ReadonlySet<number>,
    isThrough: readonly boolean[],
  ): boolean {
    return conditions.some(({ options, count }) => {
      const possible = options.filter((option) => !this.isImpossible(option, chapter));
      const others = possible.filter((option) => !targets.has(option) && !isThrough[option]);
      return others.length < count;
    });
  }

  /** The chapters that readers only reach through one of the targets. */
  private listAlwaysThrough(targets: ReadonlySet<number>): boolean[] {
    // Like in `calculate`, start from everything and take away until nothing changes.
    const isThrough = this.chapters.map(() => true);
    const queue = this.chapters.map((_, chapter) => chapter);
    for (let next = 0; next < queue.length; next++) {
      const chapter = queue[next]!;
      if (isThrough[chapter] && !this.ways[chapter]!.every(({ conditions }) =>
        this.leadsThrough(chapter, conditions, targets, isThrough))) {
        isThrough[chapter] = false;
        queue.push(...this.dependents[chapter]!);
      }
    }
    return isThrough;
  }

  private calculate(): void {
    // Start from "everything is certain" and only take away, until nothing changes. What waits
    // for itself never gets a first way in and so keeps everything.
    const queue = this.chapters.map((_, chapter) => chapter);
    const isWaiting = this.chapters.map(() => true);
    for (let next = 0; next < queue.length; next++) {
      const chapter = queue[next]!;
      isWaiting[chapter] = false;
      const ways = this.ways[chapter]!.map(({ conditions }) => this.combine(chapter, conditions));
      const known = this.certain[chapter]!;
      const result = known.map((word, position) =>
        ways.reduce((left, way) => left & way[position]!, word));
      if (result.some((word, position) => word !== known[position])) {
        this.certain[chapter] = result;
        for (const dependent of this.dependents[chapter]!) {
          if (!isWaiting[dependent]) {
            isWaiting[dependent] = true;
            queue.push(dependent);
          }
        }
      }
    }
  }

  private findBlockingCondition(chapter: number): Condition | undefined {
    return this.ways[chapter]?.flatMap(({ conditions }) => conditions)
      .find(({ options, count }) =>
        options.filter((option) => !this.isImpossible(option, chapter)).length < count);
  }

  private isImpossible(option: number, chapter: number): boolean {
    return option === chapter || this.isBlocked(option);
  }

  private findBlocking(chapter: number): number | undefined {
    return this.findBlockingCondition(chapter)?.options
      .find((option) => this.isImpossible(option, chapter));
  }

  private getBlockingPlace(chapter: number): ReferenceValue | undefined {
    return this.findBlockingCondition(chapter)?.place;
  }
}

/** Marks the bits that are set in at least `needed` of the sets. */
function countWord(sets: readonly Chapters[], word: number, needed: number): number {
  if (needed === 1) {
    return sets.reduce((result, set) => result | set[word]!, 0);
  }
  if (needed === sets.length) {
    return sets.reduce((result, set) => result & set[word]!, 0xffffffff);
  }
  let result = 0;
  for (let bit = 0; bit < 32; bit++) {
    const mask = 1 << bit;
    if (sets.filter((set) => set[word]! & mask).length >= needed) {
      result |= mask;
    }
  }
  return result;
}

const cache = new WeakMap<ProjectIndex, ReadingOrder>();

function getOrder(index: ProjectIndex): ReadingOrder {
  const order = cache.get(index) ?? new ReadingOrder(index);
  cache.set(index, order);
  return order;
}

/** Entries that hold scenes, in the order of their files. */
export function listChapters(index: ProjectIndex): readonly IndexedEntry[] {
  return getOrder(index).chapters;
}

/** One result for each list that contains the chapter. Empty when readers can never enter it. */
export function findReadings(index: ProjectIndex, chapter: IndexedEntry): Reading[] {
  return getOrder(index).getReadings(chapter);
}

export function findDeadlocks(index: ProjectIndex): Deadlock[] {
  return getOrder(index).findDeadlocks();
}
