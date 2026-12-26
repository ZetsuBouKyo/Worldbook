import { resolveId } from './reference-lookup';
import { listUndeclaredReferences } from './project-index';
import type { IndexedEntry, ProjectIndex } from './project-index';

export type RelationKind = 'reference' | 'link' | 'backlink';

export interface RelatedEntry {
  entry: IndexedEntry;
  kind: RelationKind;
  /** Reference field that names the entry, or that names the current entry for a backlink. */
  field?: string;
  /** The field is not declared, so it says less about the relation than a declared one. */
  isUndeclared?: true;
}

/**
 * Lists the entries that declared fields name, without reading orders. A reading order names every
 * chapter, which says nothing about how closely they are related.
 */
export function findDeclaredTargets(index: ProjectIndex, current: IndexedEntry): RelatedEntry[] {
  const type = index.config.types.find(({ key }) => key === current.type);
  const seen = new Set([current.path]);
  const related: RelatedEntry[] = [];
  for (const { field, target, also, values } of current.references) {
    if (type?.references.find((reference) => reference.field === field)?.isReadingOrder) {
      continue;
    }
    for (const entry of values.flatMap(({ id }) => resolveId(index, { id, target, also }))) {
      if (!seen.has(entry.path)) {
        seen.add(entry.path);
        related.push({ entry, kind: 'reference', field });
      }
    }
  }
  return related;
}

/** Lists fields and links that hold an ID. Names that merely appear in the text do not count. */
export function findRelatedEntries(index: ProjectIndex, current: IndexedEntry): RelatedEntry[] {
  const seen = new Set([current.path]);
  const related: RelatedEntry[] = [];
  const add = (item: RelatedEntry) => {
    if (!seen.has(item.entry.path)) {
      seen.add(item.entry.path);
      related.push(item);
    }
  };
  for (const { field, target, also, values } of current.references) {
    for (const { id } of values) {
      resolveId(index, { id, target, also }).forEach((entry) =>
        add({ entry, kind: 'reference', field }));
    }
  }
  for (const { id } of current.links) {
    resolveId(index, { id }).forEach((entry) => add({ entry, kind: 'link' }));
  }
  for (const { id, field } of listUndeclaredReferences(index, current)) {
    resolveId(index, { id }).forEach((entry) =>
      add({ entry, kind: 'reference', field, isUndeclared: true }));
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
      continue;
    }
    const undeclared = entry.undeclared.find(({ id }) => id === current.id);
    if (undeclared) {
      related.push({ entry, kind: 'backlink', field: undeclared.field, isUndeclared: true });
    }
  }
  return related;
}
