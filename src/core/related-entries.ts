import { resolveId } from './reference-lookup';
import type { IndexedEntry, ProjectIndex } from './project-index';

export type RelationKind = 'reference' | 'link' | 'backlink';

export interface RelatedEntry {
  entry: IndexedEntry;
  kind: RelationKind;
  /** Reference field that names the entry, or that names the current entry for a backlink. */
  field?: string;
}

/** Lists declared relations only. Names that merely appear in the text are not relations. */
export function findRelatedEntries(index: ProjectIndex, current: IndexedEntry): RelatedEntry[] {
  const seen = new Set([current.path]);
  const related: RelatedEntry[] = [];
  const add = (item: RelatedEntry) => {
    if (!seen.has(item.entry.path)) {
      seen.add(item.entry.path);
      related.push(item);
    }
  };
  for (const { field, target, values } of current.references) {
    for (const { id } of values) {
      resolveId(index, { id, target }).forEach((entry) =>
        add({ entry, kind: 'reference', field }));
    }
  }
  for (const { id } of current.links) {
    resolveId(index, { id }).forEach((entry) => add({ entry, kind: 'link' }));
  }
  // An entry can be both the target and the source of a relation, so list it again here.
  for (const entry of index.entries) {
    if (entry.path === current.path) {
      continue;
    }
    const field = entry.references
      .find(({ values }) => values.some(({ id }) => id === current.id))?.field;
    if (field !== undefined || entry.links.some(({ id }) => id === current.id)) {
      related.push({ entry, kind: 'backlink', field });
    }
  }
  return related;
}
