import { stringify } from 'yaml';
import { RELATION_CATEGORIES } from './config-check';
import type { RelationCategory } from './config-check';
import { findFieldValue } from './field-values';
import type { EntryType, ProjectConfig, RelationKind } from './project-config';
import type { IndexedEntry, ProjectIndex } from './project-index';

export interface KindSuggestion {
  kind: RelationKind;
  insertText: string;
}

export interface KindSuggestions {
  /** Offsets of the text that an accepted suggestion replaces. */
  start: number;
  end: number;
  items: KindSuggestion[];
  /** Where a mark for both directions can go. Undefined when the entry already has the field. */
  mutualAt?: number;
}

/** A type is a relation when it declares both ends. */
export function isRelationType(type: Pick<EntryType, 'references'> | undefined): boolean {
  return ['from', 'to'].every((name) => type?.references.some(({ field }) => field === name));
}

/** What the author wrote as `kind`, such as trust. */
export function getKind({ fields: { kind } }: Pick<IndexedEntry, 'fields'>): string | undefined {
  return typeof kind === 'string' && kind.trim() ? kind.trim() : undefined;
}

/** The settings of the kind that an entry uses. A kind of the author's own has none. */
export function findKindSettings(
  config: ProjectConfig, entry: IndexedEntry,
): RelationKind | undefined {
  const kind = getKind(entry);
  return config.types.find(({ key }) => key === entry.type)?.kinds
    .find(({ label }) => label === kind);
}

/** A category, or the relations that have none. */
export type CategoryFilter = RelationCategory | 'none';

/** The categories that the kinds of a project use. Empty when it uses none. */
export function listCategoryFilters({ types }: ProjectConfig): CategoryFilter[] {
  const used = new Set(types.flatMap(({ kinds }) => kinds.flatMap(({ categories = [] }) => categories)));
  return used.size ? [...RELATION_CATEGORIES.filter((name) => used.has(name)), 'none'] : [];
}

export function isInCategory(
  config: ProjectConfig, entry: IndexedEntry, category: CategoryFilter | undefined,
): boolean {
  const categories = findKindSettings(config, entry)?.categories ?? [];
  return category === undefined ||
    (category === 'none' ? !categories.length : categories.includes(category));
}

/** Suggests kinds of the configuration first, then others that the project already uses. */
export function suggestKinds(
  text: string, offset: number, index: ProjectIndex,
): KindSuggestions | undefined {
  const found = findFieldValue(text, offset, 'kind', index);
  const type = found?.type;
  if (!type || !isRelationType(type) ||
      type.references.some((reference) => reference.field === 'kind')) {
    return undefined;
  }
  const { header, start, end, value, lineStart } = found;
  const clean = (written: string) => written.replace(/^["']|["']$/g, '').trim();
  const used = new Map<string, number>();
  for (const entry of index.entries) {
    const kind = entry.type === type.key ? getKind(entry) : undefined;
    if (kind) {
      used.set(kind, (used.get(kind) ?? 0) + 1);
    }
  }
  // The index also knows what the author is typing right now, which is no suggestion.
  if (used.get(clean(value)) === 1) {
    used.delete(clean(value));
  }
  const known = new Set(type.kinds.map(({ label }) => label));
  const others = [...used].filter(([label]) => !known.has(label))
    .sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : 1))
    .map(([label]): RelationKind => ({ label }));
  const query = clean(text.slice(start, offset)).toLowerCase();
  const next = text.indexOf('\n', end) + 1;
  return {
    start, end,
    items: [...type.kinds, ...others]
      .filter(({ label }) => label.toLowerCase().includes(query))
      .map((kind) => ({ kind, insertText: stringify(kind.label, { lineWidth: 0 }).trim() })),
    // The mark goes below the kind. In the last line of a file, only the place above is free.
    ...(/^mutual:/m.test(header) ? {} : { mutualAt: next || lineStart }),
  };
}
