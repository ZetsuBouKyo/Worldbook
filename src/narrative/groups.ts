import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { listUndeclaredReferences } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findKindSettings } from '../core/relation-kinds';
import { findCircles, linkEntries } from './entry-graph';
import type { EntryGraph, OrderLink } from './entry-graph';
import { findEnds, holdsAt } from './relation-state';
import type { Timeline } from './story-position';

/** Organizations, crews, species and the like all have this type. Their `kind` tells them apart. */
export const GROUP_TYPE = 'organization';

/** The field in which a member names its groups. */
export const GROUP_FIELD = 'organizations';

export interface GroupMember {
  entry: IndexedEntry;
  /** The group to which it belongs itself. Missing when that is the current one. */
  via?: IndexedEntry;
  /** The relation that records the membership. Missing when the member only names the group. */
  relation?: IndexedEntry;
}

/** Which memberships count. Without a position, everything that is recorded does. */
export interface GroupScope {
  getTime?: Timeline;
  /** Leaves out what a viewpoint character does not know, for example. */
  accepts?: (relation: IndexedEntry) => boolean;
}

/** Whether an entry records who belongs to a group, and when. */
export function isMembership(index: ProjectIndex, entry: IndexedEntry): boolean {
  return findKindSettings(index.config, entry)?.isMembership === true &&
    (findEnds(index, entry)?.to.some(({ type }) => type === GROUP_TYPE) ?? false);
}

/** What the member is in the group, such as captain. */
export function getMemberRole(index: ProjectIndex, relation: IndexedEntry): string | undefined {
  const kind = findKindSettings(index.config, relation);
  return kind?.from ?? kind?.label;
}

/** What each entry itself says in the field for its groups. */
function listNamedGroups(index: ProjectIndex, from: IndexedEntry): OrderLink[] {
  return [
    ...from.references,
    ...listUndeclaredReferences(index, from).map((value) =>
      ({ field: value.field, target: undefined, also: undefined, values: [value] })),
  ].filter(({ field }) => field === GROUP_FIELD).flatMap(({ field, target, also, values }) =>
    values.flatMap(({ id, line, column }) => resolveId(index, { id, target, also })
      .filter(({ type }) => type === GROUP_TYPE)
      .map((to) => ({ from, field, to, line, column }))));
}

/** Relations that record a membership, by the member. */
function readMemberships(index: ProjectIndex): Map<IndexedEntry, OrderLink[]> {
  const result = new Map<IndexedEntry, OrderLink[]>();
  for (const holder of index.entries) {
    if (holder.status === 'deprecated' || !isMembership(index, holder)) {
      continue;
    }
    const { from: members, to } = findEnds(index, holder)!;
    const { line, column } = holder.references.find(({ field }) => field === 'to')!.values[0]!;
    for (const from of members) {
      result.set(from, [...(result.get(from) ?? []), ...to.filter(({ type }) => type === GROUP_TYPE)
        .map((group) => ({ from, field: 'to', to: group, line, column, holder }))]);
    }
  }
  return result;
}

const memberships = new WeakMap<ProjectIndex, ReturnType<typeof readMemberships>>();
// A timeline and a filter belong to one index, so each of them can stand for it here.
const cache = new WeakMap<object, EntryGraph>();

/** Links lead from a member to its groups. */
function getGraph(index: ProjectIndex, { getTime, accepts }: GroupScope = {}): EntryGraph {
  const recorded = memberships.get(index) ?? readMemberships(index);
  memberships.set(index, recorded);
  const key = recorded.size ? accepts ?? getTime ?? index : index;
  const known = cache.get(key);
  if (known) {
    return known;
  }
  const links = index.entries.flatMap((from): OrderLink[] => {
    // The relation knows more than the field, so it alone counts when both name a group.
    const own = (recorded.get(from) ?? []).filter(({ holder }) => accepts?.(holder!) ?? true);
    const isRecorded = new Set(own.map(({ to }) => to));
    const current = new Map(own.filter(({ holder }) => holdsAt(index, holder!, getTime))
      .map((link) => [link.to, link]));
    const named = listNamedGroups(index, from).flatMap((link) =>
      isRecorded.has(link.to) ? current.get(link.to) ?? [] : [link]);
    return [...named, ...[...current.values()].filter((link) => !named.includes(link))];
  });
  const graph = linkEntries(links);
  cache.set(key, graph);
  return graph;
}

/**
 * Lists the direct members first, then those of the groups inside. Everyone appears once, by the
 * shortest way, so groups that contain each other end as well.
 */
export function listMembers(
  index: ProjectIndex, group: IndexedEntry, scope?: GroupScope,
): GroupMember[] {
  const { after } = getGraph(index, scope);
  const seen = new Set([group.path]);
  const members: GroupMember[] = [];
  const queue = [group];
  for (let next = 0; next < queue.length; next++) {
    const via = queue[next]!;
    for (const { from: entry, holder } of after.get(via.path) ?? []) {
      if (!seen.has(entry.path)) {
        seen.add(entry.path);
        members.push({
          entry, ...(via === group ? {} : { via }), ...(holder ? { relation: holder } : {}),
        });
        queue.push(entry);
      }
    }
  }
  return members;
}

/** The groups to which an entry belongs itself, in the order in which it names them. */
export function listGroups(
  index: ProjectIndex, entry: IndexedEntry, scope?: GroupScope,
): IndexedEntry[] {
  return [...new Set((getGraph(index, scope).before.get(entry.path) ?? []).map(({ to }) => to))]
    .filter((group) => group !== entry);
}

/** The groups of an entry and the groups around those, nearest first. */
export function listAllGroups(
  index: ProjectIndex, entry: IndexedEntry, scope?: GroupScope,
): IndexedEntry[] {
  const found = new Set([entry]);
  for (const step of found) {
    listGroups(index, step, scope).forEach((group) => found.add(group));
  }
  return [...found].slice(1);
}

/** Leads from an entry to the one group in which it is drawn. */
export type GroupTree = Map<IndexedEntry, IndexedEntry>;

/**
 * Moves every entry into the first of its groups that fits. The tree never gets a circle, also
 * when groups contain each other.
 */
export function nestInGroups(
  index: ProjectIndex, entries: readonly IndexedEntry[], tree: GroupTree,
  fits: (group: IndexedEntry) => boolean, scope?: GroupScope,
): void {
  const isInside = (group: IndexedEntry, entry: IndexedEntry) => {
    for (let step: IndexedEntry | undefined = group; step; step = tree.get(step)) {
      if (step === entry) {
        return true;
      }
    }
    return false;
  };
  for (const entry of entries) {
    const group = listGroups(index, entry, scope)
      .find((item) => fits(item) && !isInside(item, entry));
    if (group) {
      tree.set(entry, group);
    }
  }
}

/** Lists groups that belong to themselves, directly or through others. */
export function findGroupCircles(index: ProjectIndex): OrderLink[][] {
  return findCircles(index.entries, getGraph(index));
}
