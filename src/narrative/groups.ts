import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { listUndeclaredReferences } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findCircles, linkEntries } from './story-order';
import type { EntryGraph, OrderLink } from './story-order';

/** Organizations, crews, species and the like all have this type. Their `kind` tells them apart. */
export const GROUP_TYPE = 'organization';

/** The field in which a member names its groups. */
export const GROUP_FIELD = 'organizations';

export interface GroupMember {
  entry: IndexedEntry;
  /** The group to which it belongs itself. Missing when that is the current one. */
  via?: IndexedEntry;
}

const cache = new WeakMap<ProjectIndex, EntryGraph>();

/** Links lead from a member to its groups. */
function getGraph(index: ProjectIndex): EntryGraph {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const links = index.entries.flatMap((from): OrderLink[] => [
    ...from.references,
    ...listUndeclaredReferences(index, from).map((value) =>
      ({ field: value.field, target: undefined, also: undefined, values: [value] })),
  ].filter(({ field }) => field === GROUP_FIELD).flatMap(({ field, target, also, values }) =>
    values.flatMap(({ id, line, column }) => resolveId(index, { id, target, also })
      .filter(({ type }) => type === GROUP_TYPE)
      .map((to) => ({ from, field, to, line, column })))));
  const graph = linkEntries(links);
  cache.set(index, graph);
  return graph;
}

/**
 * Lists the direct members first, then those of the groups inside. Everyone appears once, by the
 * shortest way, so groups that contain each other end as well.
 */
export function listMembers(index: ProjectIndex, group: IndexedEntry): GroupMember[] {
  const { after } = getGraph(index);
  const seen = new Set([group.path]);
  const members: GroupMember[] = [];
  const queue = [group];
  for (let next = 0; next < queue.length; next++) {
    const via = queue[next]!;
    for (const { from: entry } of after.get(via.path) ?? []) {
      if (!seen.has(entry.path)) {
        seen.add(entry.path);
        members.push({ entry, ...(via === group ? {} : { via }) });
        queue.push(entry);
      }
    }
  }
  return members;
}

/** Lists groups that belong to themselves, directly or through others. */
export function findGroupCircles(index: ProjectIndex): OrderLink[][] {
  return findCircles(index.entries, getGraph(index));
}
