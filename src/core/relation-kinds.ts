import { stringify } from 'yaml';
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

/** Suggests kinds of the configuration first, then others that the project already uses. */
export function suggestKinds(
  text: string, offset: number, index: ProjectIndex,
): KindSuggestions | undefined {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) {
    return undefined;
  }
  const first = text.indexOf('\n') + 1;
  const closing = /^---[ \t]*\r?$/m.exec(text.slice(first));
  const last = closing ? first + closing.index : text.length;
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  if (lineStart < first || closing && offset >= last) {
    return undefined;
  }
  const header = text.slice(first, last);
  const key = /^type:[ \t]*["']?([^\s"'#]+)/m.exec(header)?.[1];
  const type = index.config.types.find((item) => item.key === key);
  const line = /^[^\r\n]*/.exec(text.slice(lineStart))![0];
  const field = /^kind:[ \t]+/.exec(line)?.[0];
  if (!type || !isRelationType(type) || !field ||
      type.references.some((reference) => reference.field === 'kind')) {
    return undefined;
  }
  const value = line.slice(field.length).replace(/(?:^|[ \t]+)#.*$/, '').trimEnd();
  const start = lineStart + field.length;
  const end = start + value.length;
  if (offset < start || offset > end) {
    return undefined;
  }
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
