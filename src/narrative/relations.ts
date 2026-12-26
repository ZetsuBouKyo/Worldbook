import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { findRelatedEntries } from '../core/related-entries';
import type { RelatedEntry } from '../core/related-entries';
import { GROUP_FIELD, GROUP_TYPE, listMembers } from './groups';
import type { GroupMember } from './groups';
import { createInheritance } from './inherited';
import type { InheritedRelation } from './inherited';
import { findEnds, findEvent, findMarkedField, getNature } from './relation-state';
import type { Relationship } from './relation-state';
import { compareStoryOrder } from './story-order';
import type { Timeline } from './story-position';

/** Sorts relations of the same two entries by the event with which they begin. */
export function sortByStart(
  index: ProjectIndex, entries: readonly IndexedEntry[],
): { entry: IndexedEntry; isOrderUndecided: boolean }[] {
  const starts = new Map(entries.map((entry) => [entry, findEvent(index, entry, 'isValidFrom')]));
  const orders = new Map([...new Set(starts.values())].flatMap((start) =>
    start ? [[start, compareStoryOrder(index, start)] as const] : []));
  const earlier = new Map([...orders].map(([start, order]) => [start, new Set(order.earlier)]));
  // In lines that exclude each other, nobody has to know which one is first.
  const excluded = new Map([...orders].map(([start, order]) => [start, new Set(order.excluded)]));
  const isBefore = (a: IndexedEntry, b: IndexedEntry): boolean => {
    const [first, second] = [starts.get(a), starts.get(b)];
    return first !== undefined && second !== undefined && earlier.get(second)!.has(first);
  };
  const isUndecided = (a: IndexedEntry, b: IndexedEntry) =>
    !starts.get(a) || !starts.get(b) ||
    starts.get(a) !== starts.get(b) && !isBefore(a, b) && !isBefore(b, a) &&
      !excluded.get(starts.get(a)!)!.has(starts.get(b)!);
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
  /** Relations of its groups that apply to the current entry as well. */
  inherited: InheritedRelation[];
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

export function groupRelations(
  index: ProjectIndex, current: IndexedEntry, getTime?: Timeline,
): GroupedRelations {
  const inheritance = createInheritance(index, { getTime });
  const relationships = findRelationships(index, current).map((item): Relationship => {
    const members = inheritance.findReached(current, item.entry);
    const replaces = inheritance.findReplaced(item.entry);
    return {
      ...item, ...(members.length ? { members } : {}), ...(replaces.length ? { replaces } : {}),
    };
  });
  const isShown = new Set(relationships.map(({ entry }) => entry));
  const all = findRelatedEntries(index, current);
  const members = current.type === GROUP_TYPE ? listMembers(index, current, { getTime }) : [];
  const isDirect = new Set(members.filter(({ via }) => !via).map(({ entry }) => entry));
  return {
    relationships, members, inherited: inheritance.findInherited(current),
    related: all.filter(({ entry, kind, field }) => kind !== 'backlink' ||
      !isShown.has(entry) && !(field === GROUP_FIELD && isDirect.has(entry))),
  };
}
