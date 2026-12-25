import type { SourcePosition } from './entry-parser';
import type { IndexedEntry } from './project-index';
import { findWikilinks } from './wikilinks';

export interface TextMention extends SourcePosition {
  entry: IndexedEntry;
  /** The words as the author wrote them. */
  term: string;
  /** `link` is the shown text or the heading of a `[[ ]]` link. */
  place: 'heading' | 'link' | 'text' | 'summary' | 'field';
  /** Front matter key, for `summary` and `field`. */
  field?: string;
  /** Line that contains the words, without the space around it. */
  excerpt: string;
}

const WORD = '[a-z0-9_]';

// The longest term comes first, so that it hides shorter ones inside it.
function createPattern(terms: readonly string[]): RegExp | undefined {
  const written = [...new Set(terms.map((term) => term.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const isWord = (character: string) => new RegExp(WORD, 'i').test(character);
  return written.length
    ? new RegExp(written.map((term) =>
        // "Ann" must not match inside "Anna". Chinese has no such boundary.
        (isWord(term[0]!) ? `(?<!${WORD})` : '') +
        term.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') +
        (isWord(term.at(-1)!) ? `(?!${WORD})` : '')).join('|'), 'giu')
    : undefined;
}

function* findInBody(entry: IndexedEntry, pattern: RegExp): Generator<TextMention> {
  const { body } = entry;
  if (body.search(pattern) === -1) {
    return;
  }
  const links = findWikilinks(body).map(({ start, end }) =>
    ({ start, end, close: body.indexOf(']]', end) }));
  const headings = new Set(entry.headings.map(({ line }) => line));
  let offset = 0;
  for (const [position, line] of body.split('\n').entries()) {
    for (const match of line.matchAll(pattern)) {
      const at = offset + match.index;
      const link = links.find(({ start, close }) => at < close && at + match[0].length > start);
      // The ID itself is a reference, not words.
      if (link && at < link.end) {
        continue;
      }
      const place = {
        line: entry.bodyLine + position, column: match.index + 1,
      };
      yield {
        entry, term: match[0], excerpt: line.trim(), ...place,
        place: link ? 'link' : headings.has(place.line) ? 'heading' : 'text',
      };
    }
    offset += line.length + 1;
  }
}

function* findInFields(
  entry: IndexedEntry,
  pattern: RegExp,
  skipped: readonly string[],
): Generator<TextMention> {
  let field = '';
  for (const [position, line] of entry.frontMatter.split('\n').entries()) {
    const key = /^([^\s#:-][^:]*):(?=\s|$)/.exec(line);
    field = key?.[1] ?? field;
    if (skipped.includes(field)) {
      continue;
    }
    for (const match of line.matchAll(pattern)) {
      if (match.index >= (key?.[0].length ?? 0)) {
        yield {
          // The front matter starts below the opening line.
          entry, term: match[0], line: position + 2, column: match.index + 1, field,
          place: /^summary(?:_short)?$/.test(field) ? 'summary' : 'field', excerpt: line.trim(),
        };
      }
    }
  }
}

/** Finds words in the text, summaries and fields of entries. IDs in fields and links do not count. */
export function findTextMentions(
  entries: readonly IndexedEntry[],
  terms: readonly string[],
  skippedFields: (entry: IndexedEntry) => readonly string[] = () => [],
): TextMention[] {
  const pattern = createPattern(terms);
  return pattern
    ? entries.flatMap((entry) => [
        ...findInFields(entry, pattern, ['id', 'type', ...skippedFields(entry)]),
        ...findInBody(entry, pattern),
      ])
    : [];
}
