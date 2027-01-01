import type { NameStatus } from './entry-parser';
import { listUndeclaredReferences } from './project-index';
import type { IndexedEntry, ProjectIndex } from './project-index';

/** Values of one kind are alternatives, and every kind that is set has to match. */
export interface EntryFilter {
  types?: readonly string[];
  statuses?: readonly string[];
  nameStatuses?: readonly NameStatus[];
  tags?: readonly string[];
  /** ID that the entry refers or links to, such as a country. */
  refersTo?: string;
}

function refersTo(index: ProjectIndex, entry: IndexedEntry, id: string): boolean {
  return entry.references.some(({ values }) => values.some((value) => value.id === id)) ||
    entry.links.some((link) => link.id === id) ||
    listUndeclaredReferences(index, entry).some((value) => value.id === id);
}

export function filterEntries(index: ProjectIndex, filter: EntryFilter): readonly IndexedEntry[] {
  const allows = <T>(choices: readonly T[] | undefined, values: readonly (T | undefined)[]) =>
    !choices?.length || values.some((value) => value !== undefined && choices.includes(value));
  return index.entries.filter((entry) =>
    allows(filter.types, [entry.type]) && allows(filter.statuses, [entry.status]) &&
    allows(filter.nameStatuses, [entry.nameStatus]) && allows(filter.tags, entry.tags) &&
    (filter.refersTo === undefined || refersTo(index, entry, filter.refersTo)));
}

/** Leaves out the types with `search: false`. */
export function listSearched(
  { config }: Pick<ProjectIndex, 'config'>, entries: readonly IndexedEntry[],
): readonly IndexedEntry[] {
  const hidden = new Set(config.types.filter(({ isSearched }) => !isSearched).map(({ key }) => key));
  return hidden.size ? entries.filter(({ type }) => !hidden.has(type ?? '')) : entries;
}

/** Lists every tag that the search can filter by once, in a stable order. */
export function listTags(index: ProjectIndex): string[] {
  return [...new Set(listSearched(index, index.entries).flatMap(({ tags }) => tags))].sort();
}
