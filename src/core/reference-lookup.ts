import { searchEntries } from './entry-search';
import { findFrontMatterIds } from './front-matter-ids';
import type { EntryReference } from './project-config';
import type { IndexedEntry, ProjectIndex } from './project-index';
import { findWikilinks, isLinkableId } from './wikilinks';
import type { LinkToken } from './wikilinks';

export interface IdToken extends LinkToken {
  /** Set for reference fields; links in the text can point to any type. */
  target?: string;
}

export interface ReferenceSuggestion {
  entry: IndexedEntry;
  insertText: string;
}

export interface ReferenceSuggestions {
  /** Offsets of the text that an accepted suggestion replaces. */
  start: number;
  end: number;
  items: ReferenceSuggestion[];
}

interface FieldToken extends IdToken {
  field: string;
  reference?: EntryReference;
  /** Text between the field name and the token, on the same line. */
  before?: string;
}

// Works on lines, because the YAML is often incomplete while the author is typing.
function readField(text: string, offset: number, index: ProjectIndex): FieldToken | undefined {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) {
    return undefined;
  }
  const first = text.indexOf('\n') + 1;
  const closing = /^---[ \t]*\r?$/m.exec(text.slice(first));
  const last = closing ? first + closing.index : text.length;
  if (offset < first || offset >= last && closing || offset > last) {
    return undefined;
  }
  const header = text.slice(first, last);
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = /\r?\n|$/.exec(text.slice(offset))!.index + offset;
  let keyStart = lineStart;
  let key: RegExpExecArray | null;
  // A list can continue below its field name.
  while (!(key = /^([^\s#:-][^:\r\n]*):(?=\s|$)/.exec(text.slice(keyStart)))) {
    if (keyStart <= first) {
      return undefined;
    }
    keyStart = text.lastIndexOf('\n', keyStart - 2) + 1;
  }
  const valueStart = keyStart === lineStart ? lineStart + key[0].length : lineStart;
  if (offset <= valueStart && keyStart === lineStart) {
    return undefined;
  }
  const left = /[^\s,[\]{}"'#]*$/.exec(text.slice(valueStart, offset))![0];
  const right = /^[^\s,[\]{}"'#]*/.exec(text.slice(offset, lineEnd))![0];
  const start = offset - left.length;
  const type = /^type:[ \t]*["']?([^\s"'#]+)/m.exec(header)?.[1];
  const field = key[1]!;
  const { types } = index.config;
  // Any entry can record who knows it, without declaring the field for each type.
  const reference = field === 'known_by'
    ? { field, target: types.find(({ key }) => key === 'character')?.key ?? '', isMany: true }
    : types.find((item) => item.key === type)?.references.find((item) => item.field === field);
  return {
    field,
    reference,
    target: reference?.target,
    id: left + right,
    start,
    end: offset + right.length,
    before: keyStart === lineStart ? text.slice(valueStart, start) : undefined,
  };
}

/**
 * Finds the ID at a position in a reference field, a link or the entry's own `id` field. Elsewhere
 * in the front matter, it finds only values that have the form of a generated ID.
 */
export function findIdAt(text: string, offset: number, index: ProjectIndex): IdToken | undefined {
  const field = readField(text, offset, index);
  if (field && (field.reference || field.field === 'id')) {
    const { id, start, end, target } = field;
    return id ? { id, start, end, target } : undefined;
  }
  return (field ? findFrontMatterIds(text) : findWikilinks(text))
    .find(({ start, end, section }) => offset >= start && offset <= (section?.end ?? end));
}

/** Returns every entry the ID can mean. The caller must not pick one of several. */
export function resolveId(
  index: ProjectIndex,
  { id, target }: Pick<IdToken, 'id' | 'target'>,
): readonly IndexedEntry[] {
  const matches = index.entriesById.get(id) ?? [];
  const typed = matches.filter(({ type }) => type === target);
  return typed.length ? typed : matches;
}

function suggest(index: ProjectIndex, query: string, target?: string): IndexedEntry[] {
  return searchEntries(index, query)
    .filter(({ entry, field }) => field !== 'text' && (!target || entry.type === target))
    .map(({ entry }) => entry);
}

/** Suggests entries for a reference field, by its target type, or for a `[[` link. */
export function suggestReferences(
  text: string,
  offset: number,
  index: ProjectIndex,
): ReferenceSuggestions | undefined {
  const field = readField(text, offset, index);
  if (field) {
    if (!field.reference) {
      return undefined;
    }
    const { isMany, target } = field.reference;
    const query = text.slice(field.start, offset);
    // A list written on the line of its field needs brackets to stay a list.
    const needsBrackets = isMany && field.before !== undefined && !field.before.trim();
    return {
      start: field.start,
      end: field.end,
      items: suggest(index, query, target).map((entry) =>
        ({ entry, insertText: needsBrackets ? '[' + entry.id + ']' : entry.id })),
    };
  }
  const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
  const query = /\[\[([^[\]|#]*)$/.exec(line)?.[1];
  if (query === undefined) {
    return undefined;
  }
  const rest = /^([^[\]|#\r\n]*)(\||#|\]\])/.exec(text.slice(offset));
  // A heading or text that the author already wrote stays as it is.
  const hasMore = rest !== null && rest[2] !== ']]';
  return {
    start: offset - query.length,
    end: offset + (rest ? rest[1]!.length + (hasMore ? 0 : 2) : 0),
    items: suggest(index, query).filter(({ id }) => isLinkableId(id)).map((entry) => {
      const label = entry.name === entry.id ? '' : '|' + entry.name.replace(/[[\]|\r\n]+/g, ' ');
      return { entry, insertText: hasMore ? entry.id : entry.id + label + ']]' };
    }),
  };
}
