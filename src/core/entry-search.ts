import type { IndexedEntry, ProjectIndex } from './project-index';

export type SearchField = 'name' | 'alias' | 'former-name' | 'search-field' | 'id' | 'text';

// A single character appears in almost every text, so it only searches names and IDs.
const MIN_TEXT_QUERY_LENGTH = 2;

export interface SearchMatch {
  entry: IndexedEntry;
  /** Field that best matched the query. */
  field: SearchField;
  /** Front matter key that matched, only for `search-field`. */
  key?: string;
  /** Matched value, or the line of text containing it, as the author wrote it. */
  value: string;
}

// Treats full-width and half-width forms, and upper and lower case, as the same text.
function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim();
}

function rank(value: string, query: string): number | undefined {
  const text = normalize(value);
  if (text === query) {
    return 0;
  }
  const position = text.indexOf(query);
  return position === -1 ? undefined : position === 0 ? 1 : 2;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findLine(body: string, query: string): string | undefined {
  return [...query].length < MIN_TEXT_QUERY_LENGTH
    ? undefined
    : body.split(/\r?\n/).find((line) => normalize(line).includes(query))?.trim();
}

/**
 * Lists each matching entry once, exact matches first and matches in the text last. Entries sharing a name are all returned.
 * `entries` narrows the search to some of the project. A match is only a candidate for the author to open and never implies a relation.
 */
export function searchEntries(
  index: ProjectIndex,
  text: string,
  entries: readonly IndexedEntry[] = index.entries,
): SearchMatch[] {
  const query = normalize(text);
  const results: (SearchMatch & { rank: number; order: number })[] = [];
  for (const entry of entries) {
    const candidates: [SearchField, string, string?][] = [
      // An unnamed entry shows its ID as its name, which must not count as a name.
      ...(entry.name === entry.id ? [] : [['name', entry.name] as [SearchField, string]]),
      ...entry.aliases.map((value): [SearchField, string] => ['alias', value]),
      ...entry.formerNames.map((value): [SearchField, string] => ['former-name', value]),
      ...entry.searchNames.map(({ key, value }): [SearchField, string, string] =>
        ['search-field', value, key]),
      ['id', entry.id],
    ];
    const matches = candidates.flatMap(([field, value, key], order) => {
      const found = rank(value, query);
      return found === undefined ? [] : [{ entry, field, key, value, rank: found, order }];
    });
    const best = matches.sort((a, b) => a.rank - b.rank || a.order - b.order)[0];
    if (best) {
      results.push(best);
      continue;
    }
    const line = findLine(entry.body, query);
    if (line !== undefined) {
      results.push({ entry, field: 'text', value: line, rank: 3, order: 0 });
    }
  }
  const fields: SearchField[] = ['name', 'alias', 'former-name', 'search-field', 'id', 'text'];
  return results
    .sort((a, b) => a.rank - b.rank ||
      fields.indexOf(a.field) - fields.indexOf(b.field) ||
      compareText(a.entry.name, b.entry.name) ||
      compareText(a.entry.path, b.entry.path))
    .map(({ entry, field, key, value }) => ({ entry, field, key, value }));
}
