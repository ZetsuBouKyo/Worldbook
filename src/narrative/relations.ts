import type { ParsedReference } from '../core/entry-parser';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findRelatedEntries } from '../core/related-entries';
import type { RelatedEntry } from '../core/related-entries';

/** An entry that describes how one entry relates to another, seen from one of the two. */
export interface Relationship {
  entry: IndexedEntry;
  /** Entries at the other end. Empty when that field is not filled in yet. */
  others: IndexedEntry[];
  /** Whether the relation starts at the current entry. */
  isOutgoing: boolean;
  /** What the author wrote as `kind`, such as trust. */
  kind?: string;
}

export interface GroupedRelations {
  relationships: Relationship[];
  /** Entries that name the current organization in their `organizations` field. */
  members: IndexedEntry[];
  /** Everything that the other two groups do not show. */
  related: RelatedEntry[];
}

/** Trust and its answer can differ, so both directions stay separate. */
function findRelationships(index: ProjectIndex, current: IndexedEntry): Relationship[] {
  const resolve = ({ target, values }: ParsedReference) =>
    values.flatMap(({ id }) => resolveId(index, { id, target }));
  return index.entries.flatMap((entry) => {
    const from = entry.references.find(({ field }) => field === 'from');
    const to = entry.references.find(({ field }) => field === 'to');
    if (!from || !to || entry === current) {
      return [];
    }
    const starts = resolve(from);
    const ends = resolve(to);
    const isOutgoing = starts.includes(current);
    if (!isOutgoing && !ends.includes(current)) {
      return [];
    }
    const { kind } = entry.fields;
    return [{
      entry, isOutgoing, others: isOutgoing ? ends : starts,
      ...(typeof kind === 'string' && kind.trim() ? { kind: kind.trim() } : {}),
    }];
  });
}

export function groupRelations(index: ProjectIndex, current: IndexedEntry): GroupedRelations {
  const relationships = findRelationships(index, current);
  const isShown = new Set(relationships.map(({ entry }) => entry));
  const all = findRelatedEntries(index, current);
  const members = current.type === 'organization'
    ? all.filter(({ kind, field }) => kind === 'backlink' && field === 'organizations')
      .map(({ entry }) => entry)
    : [];
  members.forEach((entry) => isShown.add(entry));
  return {
    relationships, members,
    related: all.filter(({ entry, kind }) => kind !== 'backlink' || !isShown.has(entry)),
  };
}
