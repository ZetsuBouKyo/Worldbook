import type { ParsedReference } from '../core/entry-parser';
import type { RelationKind } from '../core/project-config';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findRelatedEntries } from '../core/related-entries';
import type { RelatedEntry } from '../core/related-entries';
import { findKindSettings, getKind } from '../core/relation-kinds';
import { GROUP_FIELD, GROUP_TYPE, listMembers } from './groups';
import type { GroupMember } from './groups';
import { compareStoryOrder } from './story-order';
import type { Timeline } from './story-position';

/** An entry that describes how one entry relates to another, seen from one of the two. */
export interface Relationship {
  entry: IndexedEntry;
  /** Entries at the other end. Empty when that field is not filled in yet. */
  others: IndexedEntry[];
  /** Whether the relation starts at the current entry. */
  isOutgoing: boolean;
  /** It holds in both directions, so neither end comes first. */
  isMutual?: true;
  /** What the author wrote as `kind`, such as trust. */
  kind?: string;
  /** What the entry at the other end is, such as master. */
  role?: string;
  /** Events with which the relation begins and ends. */
  start?: IndexedEntry;
  end?: IndexedEntry;
  /** Nothing says whether it begins before or after another relation of the same two. */
  isOrderUndecided?: true;
}

/** Where a relation stands at the story position. */
export interface RelationState {
  state: 'active' | 'ended' | 'later' | 'undecided';
  /** It ends with the position itself, so it still holds in that scene. */
  endsHere?: true;
}

export interface RelationEnds {
  from: IndexedEntry[];
  to: IndexedEntry[];
}

/** Reads both ends. Undefined when the type of the entry is no relation. */
export function findEnds(index: ProjectIndex, entry: IndexedEntry): RelationEnds | undefined {
  const read = (name: string) => {
    const reference = entry.references.find(({ field }) => field === name);
    return reference?.values.flatMap(({ id }) =>
      resolveId(index, { id, target: reference.target, also: reference.also }));
  };
  const [from, to] = [read('from'), read('to')];
  return from && to ? { from, to } : undefined;
}

/** What a relation says besides its ends: its kind, the two roles and whether it goes both ways. */
export interface RelationNature {
  kind?: string;
  roles: Pick<RelationKind, 'from' | 'to'>;
  isMutual: boolean;
}

export function getNature(index: ProjectIndex, entry: IndexedEntry): RelationNature {
  const kind = getKind(entry);
  const { from, to } = findKindSettings(index.config, entry) ?? {};
  // Only the entry decides. The configuration fills the field in when the author picks a kind.
  return { ...(kind ? { kind } : {}), roles: { from, to }, isMutual: entry.fields.mutual === true };
}

type Mark = 'isValidFrom' | 'isValidUntil';

function findMarkedField(
  index: ProjectIndex, entry: IndexedEntry, mark: Mark,
): ParsedReference | undefined {
  const field = index.config.types.find(({ key }) => key === entry.type)?.references
    .find((reference) => reference[mark])?.field;
  return field === undefined
    ? undefined
    : entry.references.find((reference) => reference.field === field);
}

/** The event in a marked field, if the ID stands for a single entry. */
function findEvent(
  index: ProjectIndex, entry: IndexedEntry, mark: Mark,
): IndexedEntry | undefined {
  const reference = findMarkedField(index, entry, mark);
  const matches = (reference?.values ?? [])
    .flatMap(({ id }) => resolveId(index, { id, target: reference!.target }));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Undefined when the project does not record when relations begin or end. */
export function getRelationState(
  index: ProjectIndex, entry: IndexedEntry, getTime: Timeline,
): RelationState | undefined {
  if (!findMarkedField(index, entry, 'isValidFrom') &&
      !findMarkedField(index, entry, 'isValidUntil')) {
    return undefined;
  }
  const end = findEvent(index, entry, 'isValidUntil');
  if (end && getTime(end).time === 'present') {
    return { state: 'active', endsHere: true };
  }
  const { time, isEnded } = getTime(entry);
  if (isEnded) {
    return { state: 'ended' };
  }
  switch (time) {
    case 'past':
    case 'present':
      return { state: 'active' };
    case 'future':
      return { state: 'later' };
    default:
      return { state: 'undecided' };
  }
}

/** Sorts relations of the same two entries by the event with which they begin. */
export function sortByStart(
  index: ProjectIndex, entries: readonly IndexedEntry[],
): { entry: IndexedEntry; isOrderUndecided: boolean }[] {
  const starts = new Map(entries.map((entry) => [entry, findEvent(index, entry, 'isValidFrom')]));
  const earlier = new Map([...new Set(starts.values())].flatMap((start) =>
    start ? [[start, new Set(compareStoryOrder(index, start).earlier)] as const] : []));
  const isBefore = (a: IndexedEntry, b: IndexedEntry): boolean => {
    const [first, second] = [starts.get(a), starts.get(b)];
    return first !== undefined && second !== undefined && earlier.get(second)!.has(first);
  };
  const isUndecided = (a: IndexedEntry, b: IndexedEntry) =>
    !starts.get(a) || !starts.get(b) ||
    starts.get(a) !== starts.get(b) && !isBefore(a, b) && !isBefore(b, a);
  // Those without a beginning come last. Otherwise the order of the index breaks ties.
  const rest = [...entries].sort((a, b) => Number(!starts.get(a)) - Number(!starts.get(b)));
  const sorted: IndexedEntry[] = [];
  while (rest.length) {
    const next = rest.findIndex((entry) => !rest.some((other) => isBefore(other, entry)));
    sorted.push(...rest.splice(next, 1));
  }
  return sorted.map((entry) => ({
    entry,
    isOrderUndecided: findMarkedField(index, entry, 'isValidFrom') !== undefined &&
      entries.some((other) => other !== entry && isUndecided(entry, other)),
  }));
}

export interface GroupedRelations {
  relationships: Relationship[];
  /** Direct members of the current group, then those who belong to it through other groups. */
  members: GroupMember[];
  /** Everything that the other two groups do not show. */
  related: RelatedEntry[];
}

/** Trust and its answer can differ, so both directions stay separate. */
export function findRelationships(index: ProjectIndex, current: IndexedEntry): Relationship[] {
  const found = index.entries.flatMap((entry): Relationship[] => {
    const ends = entry === current ? undefined : findEnds(index, entry);
    const isOutgoing = ends?.from.includes(current) ?? false;
    if (!ends || !isOutgoing && !ends.to.includes(current)) {
      return [];
    }
    const { kind, roles, isMutual } = getNature(index, entry);
    const role = isOutgoing ? roles.to : roles.from;
    const start = findEvent(index, entry, 'isValidFrom');
    const end = findEvent(index, entry, 'isValidUntil');
    return [{
      entry, isOutgoing, others: isOutgoing ? ends.to : ends.from,
      ...(isMutual ? { isMutual } : {}), ...(kind ? { kind } : {}), ...(role ? { role } : {}),
      ...(start ? { start } : {}), ...(end ? { end } : {}),
    }];
  });
  // Relations to the same character stay together, one direction after the other.
  const pairs = new Map<string, Map<string, Relationship[]>>();
  for (const item of found) {
    const key = item.others.map(({ path }) => path).join('\n');
    const pair = pairs.get(key) ?? new Map<string, Relationship[]>();
    pairs.set(key, pair);
    const direction = item.isMutual ? 'both' : item.isOutgoing ? 'from' : 'to';
    pair.set(direction, [...(pair.get(direction) ?? []), item]);
  }
  return [...pairs.values()].flatMap((pair) => [...pair.values()]).flatMap((items) =>
    sortByStart(index, items.map(({ entry }) => entry)).map(({ entry, isOrderUndecided }) => ({
      ...items.find((item) => item.entry === entry)!,
      ...(isOrderUndecided ? { isOrderUndecided } : {}),
    })));
}

export function groupRelations(index: ProjectIndex, current: IndexedEntry): GroupedRelations {
  const relationships = findRelationships(index, current);
  const isShown = new Set(relationships.map(({ entry }) => entry));
  const all = findRelatedEntries(index, current);
  const members = current.type === GROUP_TYPE ? listMembers(index, current) : [];
  const isDirect = new Set(members.filter(({ via }) => !via).map(({ entry }) => entry));
  return {
    relationships, members,
    related: all.filter(({ entry, kind, field }) => kind !== 'backlink' ||
      !isShown.has(entry) && !(field === GROUP_FIELD && isDirect.has(entry))),
  };
}
