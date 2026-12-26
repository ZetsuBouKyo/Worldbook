import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { acceptsType } from '../core/project-config';
import { findDeclaredTargets } from '../core/related-entries';
import { isRelationType } from '../core/relation-kinds';
import { isReadType } from '../core/story-fields';
import { GROUP_FIELD, GROUP_TYPE, listMembers } from './groups';
import { getNature, getRelationState } from './relations';
import type { RelationState } from './relations';
import { findCast } from './scenes';
import type { Timeline } from './story-position';

/** More than this is hard to read long before it becomes slow to draw. */
export const MAX_CHARACTERS = 100;
export const MAX_LINES = 300;

export interface GraphScope {
  /** The entry in the middle. Without one, the graph shows the whole project. */
  center?: IndexedEntry;
  /** Also shows who relates to the characters of the usual scope. */
  isWide?: boolean;
  getTime?: Timeline;
  /** Shows relations that have ended or not begun at the story position. */
  showsAll?: boolean;
}

export interface GraphRelation {
  entry: IndexedEntry;
  /** Missing without a story position, or when the project records no times. */
  state?: RelationState;
}

/** All shown relations between the same two. */
export interface GraphLine {
  key: string;
  ends: readonly [IndexedEntry, IndexedEntry];
  relations: GraphRelation[];
  /** Whether a relation leads to the first or the second end. */
  toFirst: boolean;
  toSecond: boolean;
}

/** A character, or another entry at the end of a relation, such as an organization. */
export interface GraphCharacter {
  entry: IndexedEntry;
  /** Steps from the middle. */
  distance: number;
  /** It belongs to the entry in the middle, which is no character. */
  isMember?: true;
}

/** Characters who are connected with each other, or with the same entry in the middle. */
export interface GraphGroup {
  /** Nearest first, then those with the most lines. */
  characters: GraphCharacter[];
  lines: GraphLine[];
}

export type BrokenCause = 'empty' | 'missing' | 'repeated' | 'same';

/** A relation that cannot be drawn. */
export interface BrokenRelation {
  entry: IndexedEntry;
  cause: BrokenCause;
}

export interface RelationGraph {
  /**
   * Set when the middle is no character, such as a country. It is in none of the groups, but lines
   * can lead to it when it has relations of its own.
   */
  hub?: IndexedEntry;
  groups: GraphGroup[];
  broken: BrokenRelation[];
  /** What belongs to the scope, before the limits and without the hub. */
  characterCount: number;
  /** The same for ends of relations that are no characters, by type. */
  otherCounts: ReadonlyMap<string, number>;
  lineCount: number;
  /** Relations of the scope that the story position hides. */
  hiddenCount: number;
  /** Characters of the project without a line. Only counted for the whole project. */
  unrelatedCount: number;
}

/** Types that relations connect. */
interface EndTypes {
  /** The main types of both ends, usually only characters. */
  main: Set<string>;
  characters: Set<string>;
  /** Organizations, and further types that the ends accept as well. */
  others: Set<string>;
}

function listEndTypes({ config }: ProjectIndex): EndTypes {
  const ends = config.types.filter(isRelationType).flatMap(({ references }) =>
    references.filter(({ field }) => field === 'from' || field === 'to'));
  const main = new Set(ends.map(({ target }) => target));
  const all = new Set([...main, ...ends.flatMap(({ also = [] }) => also)]);
  const isCharacter = (type: string) =>
    type === 'character' || type !== GROUP_TYPE && main.has(type);
  return {
    main,
    characters: new Set([...all].filter(isCharacter)),
    others: new Set([...all].filter((type) => !isCharacter(type))),
  };
}

/** Whether an entry of this type is drawn as a character. */
export function isCharacterType(index: ProjectIndex, type: string | undefined): boolean {
  return listEndTypes(index).characters.has(type ?? '');
}

/** Types whose entries can be in the middle: characters, and what declared fields link with them. */
export function listCenterTypes(index: ProjectIndex): string[] {
  const { config } = index;
  const { main, characters, others } = listEndTypes(index);
  if (!main.size) {
    return [];
  }
  const named = new Set(config.types.filter(({ key }) => main.has(key))
    .flatMap(({ references }) => references.map(({ target }) => target)));
  return config.types.filter((type) => !isRelationType(type) && (
    characters.has(type.key) || others.has(type.key) || named.has(type.key) ||
    isReadType(config, type.key) ||
    type.references.some(({ target }) => main.has(target)))).map(({ key }) => key);
}

interface Link {
  entry: IndexedEntry;
  from: IndexedEntry[];
  to: IndexedEntry[];
}

function readEnd(
  index: ProjectIndex, entry: IndexedEntry, name: string,
): { found: IndexedEntry[]; cause?: BrokenCause } {
  const { target, also, values } = entry.references.find(({ field }) => field === name)!;
  if (!values.length) {
    return { found: [], cause: 'empty' };
  }
  const matches = values.map(({ id }) =>
    resolveId(index, { id, target, also }).filter(({ type }) => acceptsType({ target, also }, type)));
  return {
    found: matches.flatMap((items) => items.length === 1 ? items : []),
    ...(matches.some(({ length }) => !length) ? { cause: 'missing' as const }
      : matches.some(({ length }) => length > 1) ? { cause: 'repeated' as const } : {}),
  };
}

function readLinks(index: ProjectIndex): { links: Link[]; broken: (Link & BrokenRelation)[] } {
  const types = new Set(index.config.types.filter(isRelationType).map(({ key }) => key));
  const links: Link[] = [];
  const broken: (Link & BrokenRelation)[] = [];
  for (const entry of index.entries) {
    if (!types.has(entry.type ?? '') || entry.status === 'deprecated') {
      continue;
    }
    const [from, to] = [readEnd(index, entry, 'from'), readEnd(index, entry, 'to')];
    const link = { entry, from: from.found, to: to.found };
    const cause = from.cause ?? to.cause ??
      (link.from.some((end) => link.to.includes(end)) ? 'same' : undefined);
    if (cause) {
      broken.push({ ...link, cause });
    } else {
      links.push(link);
    }
  }
  return { links, broken };
}

function joinLinks(
  index: ProjectIndex, links: readonly (Link & { state?: RelationState })[],
): GraphLine[] {
  const lines = new Map<string, GraphLine>();
  for (const { entry, from, to, state } of links) {
    const { isMutual } = getNature(index, entry);
    for (const [start, end] of from.flatMap((a) => to.map((b) => [a, b] as const))) {
      const ends = start.path < end.path ? [start, end] as const : [end, start] as const;
      const key = JSON.stringify(ends.map(({ path }) => path));
      const line = lines.get(key) ?? { key, ends, relations: [], toFirst: false, toSecond: false };
      lines.set(key, line);
      line.relations.push({ entry, ...(state ? { state } : {}) });
      line.toFirst ||= isMutual || end === ends[0];
      line.toSecond ||= isMutual || end === ends[1];
    }
  }
  return [...lines.values()];
}

type Neighbors = ReadonlyMap<IndexedEntry, readonly IndexedEntry[]>;

function mapNeighbors(lines: readonly GraphLine[]): Neighbors {
  const neighbors = new Map<IndexedEntry, IndexedEntry[]>();
  for (const { ends: [a, b] } of lines) {
    for (const [start, end] of [[a, b], [b, a]] as const) {
      const known = neighbors.get(start);
      if (known) {
        known.push(end);
      } else {
        neighbors.set(start, [end]);
      }
    }
  }
  return neighbors;
}

/** Adds everyone up to the given distance. */
function spread(distances: Map<IndexedEntry, number>, neighbors: Neighbors, limit: number): void {
  const queue = [...distances.keys()];
  for (let next = 0; next < queue.length; next++) {
    const distance = distances.get(queue[next]!)! + 1;
    for (const other of distance > limit ? [] : neighbors.get(queue[next]!) ?? []) {
      if (!distances.has(other)) {
        distances.set(other, distance);
        queue.push(other);
      }
    }
  }
}

/** Everyone whom declared fields link with an entry, whichever side names the other. */
function findMembers(
  index: ProjectIndex, center: IndexedEntry, canShow: (entry: IndexedEntry) => boolean,
): Set<IndexedEntry> {
  const isGroup = center.type === GROUP_TYPE;
  // A group belongs to those that it names in this field, and not the other way round.
  const named = findDeclaredTargets(index, center)
    .filter(({ field }) => !(isGroup && field === GROUP_FIELD)).map(({ entry }) => entry);
  const naming = index.entries.filter((entry) => canShow(entry) &&
    entry.references.some(({ target, also, values }) => values.some(({ id }) =>
      id === center.id && resolveId(index, { id, target, also }).includes(center))));
  return new Set([
    ...(center.story ? findCast(index, center) : []), ...named, ...naming,
    ...(isGroup ? listMembers(index, center).map(({ entry }) => entry) : []),
  ].filter((entry) => entry !== center && canShow(entry)));
}

/** Counts entries by type, in the order in which the types appear. */
export function countTypes(entries: readonly IndexedEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { type = '' } of entries) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return counts;
}

/** Collects what to draw. It never changes the order of equal characters, so graphs stay alike. */
export function buildRelationGraph(
  index: ProjectIndex, { center, isWide, getTime, showsAll }: GraphScope = {},
): RelationGraph {
  const { characters: characterTypes, others } = listEndTypes(index);
  const { links, broken } = readLinks(index);
  const timed = links.map((link) => {
    const state = getTime && getRelationState(index, link.entry, getTime);
    return { ...link, ...(state ? { state } : {}) };
  });
  const isHidden = ({ state }: { state?: RelationState }) =>
    !showsAll && (state?.state === 'ended' || state?.state === 'later');
  const all = joinLinks(index, timed.filter((link) => !isHidden(link)));
  const neighbors = mapNeighbors(all);
  const places = new Map(index.entries.map((entry, place) => [entry, place]));
  const countLines = (entry: IndexedEntry) => neighbors.get(entry)?.length ?? 0;
  const isCharacter = (entry: IndexedEntry) => characterTypes.has(entry.type ?? '');
  // Organizations and the like only matter here when a relation leads to them.
  const canShow = (entry: IndexedEntry) =>
    isCharacter(entry) || others.has(entry.type ?? '') && neighbors.has(entry);
  const sort = (distances: ReadonlyMap<IndexedEntry, number>): GraphCharacter[] =>
    [...distances].map(([entry, distance]) => ({ entry, distance })).sort((a, b) =>
      a.distance - b.distance || countLines(b.entry) - countLines(a.entry) ||
      places.get(a.entry)! - places.get(b.entry)!);

  const clusters: GraphCharacter[][] = [];
  const hub = center && !isCharacter(center) ? center : undefined;
  if (center) {
    const members = hub ? findMembers(index, hub, canShow) : new Set<IndexedEntry>();
    const distances = new Map<IndexedEntry, number>([
      [center, 0], ...[...members].map((entry) => [entry, 1] as const)]);
    spread(distances, neighbors, isWide ? 2 : 1);
    if (hub) {
      distances.delete(hub);
    }
    clusters.push(sort(distances).map((item) =>
      members.has(item.entry) ? { ...item, isMember: true } : item));
  } else {
    const done = new Set<IndexedEntry>();
    // The one with the most lines comes first and becomes the middle of its group.
    for (const { entry } of sort(new Map([...neighbors.keys()].map((entry) => [entry, 0])))) {
      if (!done.has(entry)) {
        const distances = new Map([[entry, 0]]);
        spread(distances, neighbors, Infinity);
        distances.forEach((_, other) => done.add(other));
        clusters.push(sort(distances));
      }
    }
    clusters.sort((a, b) => b.length - a.length);
  }

  const everyone = clusters.flat().map(({ entry }) => entry);
  const inScope = new Set([...(hub ? [hub] : []), ...everyone]);
  const touchesScope = ({ from, to }: Link) =>
    !center || [...from, ...to].some((entry) => inScope.has(entry));
  const kept = clusters.flat().slice(0, MAX_CHARACTERS);
  const distances = new Map([
    ...(hub ? [[hub, 0] as const] : []),
    ...kept.map(({ entry, distance }) => [entry, distance] as const),
  ]);
  const scoped = all.filter(({ ends }) => ends.every((entry) => inScope.has(entry)));
  // First one line toward the middle for each character, so that nobody seems unconnected.
  const isReached = new Set<IndexedEntry>();
  const ranked = scoped.filter(({ ends }) => ends.every((entry) => distances.has(entry)))
    .map((line) => {
      const [a, b] = line.ends.map((entry) => distances.get(entry)!) as [number, number];
      return { line, near: Math.min(a, b), far: Math.max(a, b), outer: line.ends[a > b ? 0 : 1] };
    })
    .sort((a, b) => a.near + a.far - b.near - b.far ||
      b.line.relations.length - a.line.relations.length || (a.line.key < b.line.key ? -1 : 1))
    .map((item) => {
      const isWay = item.near < item.far && !isReached.has(item.outer);
      if (isWay) {
        isReached.add(item.outer);
      }
      return { ...item, isWay };
    });
  const drawn = [...ranked.filter(({ isWay }) => isWay), ...ranked.filter(({ isWay }) => !isWay)]
    .slice(0, MAX_LINES).map(({ line }) => line);
  const groups = clusters.map((characters): GraphGroup => {
    const shown = characters.filter(({ entry }) => distances.has(entry));
    const ends = new Set([...(hub ? [hub] : []), ...shown.map(({ entry }) => entry)]);
    return { characters: shown, lines: drawn.filter((line) => ends.has(line.ends[0])) };
  }).filter(({ characters }) => characters.length);
  return {
    ...(hub ? { hub } : {}),
    groups,
    broken: broken.filter(touchesScope).map(({ entry, cause }) => ({ entry, cause })),
    characterCount: everyone.filter(isCharacter).length,
    otherCounts: countTypes(everyone.filter((entry) => !isCharacter(entry))),
    lineCount: scoped.length,
    hiddenCount: timed.filter((link) => isHidden(link) && touchesScope(link)).length,
    unrelatedCount: center ? 0 : index.entries.filter((entry) =>
      isCharacter(entry) && entry.status !== 'deprecated' && !inScope.has(entry)).length,
  };
}
