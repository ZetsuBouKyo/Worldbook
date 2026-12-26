import { searchEntries } from './entry-search';
import { getKnowledgeTarget } from './knowledge-fields';
import { listStoryFields } from './story-fields';
import { findFrontMatterIds } from './front-matter-ids';
import { acceptsType } from './project-config';
import type { EntryReference, ProjectConfig } from './project-config';
import type { IndexedEntry, ProjectIndex } from './project-index';
import { findWikilinks, isInTable, isLinkableId } from './wikilinks';
import type { LinkToken } from './wikilinks';

export interface IdToken extends LinkToken {
  /** Set for reference fields; links in the text can point to any type. */
  target?: string;
  /** Further types that the field accepts. */
  also?: readonly string[];
}

export interface ReferenceSuggestion {
  entry: IndexedEntry;
  /** Set when a heading of the entry is suggested instead of the entry. */
  heading?: string;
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
  reference?: Pick<EntryReference, 'target' | 'also' | 'isMany'>;
  /** Text between the field name and the token, on the same line. */
  before?: string;
}

/** Finds the field inside a list of mappings, such as `events` inside `scenes`. */
function findNestedField(text: string): {
  name: string; end: number; isOnLine: boolean;
} | undefined {
  const key = [...text.matchAll(/(?<=[\s{,-])([A-Za-z_]+):(?=\s|$)/g)].at(-1);
  // After a closing brace, the next item of the outer list begins.
  if (!key || text.includes('}', key.index)) {
    return undefined;
  }
  const isOnLine = !text.slice(key.index).includes('\n');
  // An item further left than the key starts again in the outer list.
  const column = key.index - text.lastIndexOf('\n', key.index) - 1;
  const item = /(?:^|\n)([ \t]*)-[ \t]*[^\n]*$/.exec(text);
  return isOnLine || !item || item[1]!.length >= column
    ? { name: key[1]!, end: key.index + key[0].length, isOnLine }
    : undefined;
}

/** An item of `known_by` is an ID, or a mapping in which only some keys hold one. */
function getKnowledgeField(config: ProjectConfig, key?: string): FieldToken['reference'] {
  if (key === undefined) {
    return { target: getKnowledgeTarget(config, 'who'), isMany: true };
  }
  return key === 'who' || key === 'since'
    ? { target: getKnowledgeTarget(config, key), isMany: false }
    : undefined;
}

/** In numbers, `to` holds a character and `since` an event. */
function getNumberField(
  config: ProjectConfig, type: string | undefined, field: string, key?: string,
): FieldToken['reference'] {
  const { attitudes = [], sharedValues = [] } = config.types.find((item) => item.key === type) ?? {};
  const isAttitude = field === 'attitudes' && attitudes.length > 0;
  if (isAttitude && key === 'to') {
    return { target: getKnowledgeTarget(config, 'who'), isMany: false };
  }
  return key === 'since' && (isAttitude || sharedValues.some((item) => item.key === field))
    ? { target: getKnowledgeTarget(config, 'since'), isMany: false }
    : undefined;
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
  const nested = findNestedField(text.slice(keyStart, start));
  const storyField = listStoryFields(index.config, type)
    .find(({ path }) => path === [field, ...(nested ? [nested.name] : [])].join('.'));
  // Any entry can record who knows it, without declaring the field for each type.
  const reference: FieldToken['reference'] = field === 'known_by'
    ? getKnowledgeField(index.config, nested?.name)
    : types.find((item) => item.key === type)?.references.find((item) => item.field === field) ??
      storyField ?? getNumberField(index.config, type, field, nested?.name);
  const isOnFieldLine = nested ? nested.isOnLine : keyStart === lineStart;
  const beforeStart = nested ? keyStart + nested.end : valueStart;
  return {
    field,
    reference,
    // An empty target fits any type, like a link.
    target: reference?.target || undefined,
    ...(reference?.also ? { also: reference.also } : {}),
    id: left + right,
    start,
    end: offset + right.length,
    before: isOnFieldLine ? text.slice(beforeStart, start) : undefined,
  };
}

/**
 * Finds the ID at a position in a reference field, a link or the entry's own `id` field. Elsewhere
 * in the front matter, it finds only values that have the form of a generated ID.
 */
export function findIdAt(text: string, offset: number, index: ProjectIndex): IdToken | undefined {
  const field = readField(text, offset, index);
  if (field && (field.reference || field.field === 'id')) {
    const { id, start, end, target, also } = field;
    return id ? { id, start, end, target, ...(also ? { also } : {}) } : undefined;
  }
  return (field ? findFrontMatterIds(text) : findWikilinks(text))
    .find(({ start, end, section }) => offset >= start && offset <= (section?.end ?? end));
}

/** Returns every entry the ID can mean. The caller must not pick one of several. */
export function resolveId(
  index: ProjectIndex,
  { id, target, also }: Pick<IdToken, 'id' | 'target' | 'also'>,
): readonly IndexedEntry[] {
  const matches = index.entriesById.get(id) ?? [];
  const typed = matches.filter(({ type }) => acceptsType({ target, also }, type));
  return typed.length ? typed : matches;
}

function suggest(
  index: ProjectIndex, query: string, { target, also }: Pick<IdToken, 'target' | 'also'> = {},
): IndexedEntry[] {
  return searchEntries(index, query)
    .filter(({ entry, field }) =>
      field !== 'text' && (!target || acceptsType({ target, also }, entry.type)))
    .map(({ entry }) => entry);
}

/** Suggests the headings of the entry whose ID is already written before the `#`. */
function suggestSections(
  text: string,
  offset: number,
  index: ProjectIndex,
  id: string,
  typed: string,
): ReferenceSuggestions {
  const query = typed.trim().toLowerCase();
  const rest = /^([^[\]|\r\n]*?)(\\?\||\]\])/.exec(text.slice(offset));
  const ending = !rest || rest[2] === ']]' ? ']]' : '';
  const items = new Map<string, ReferenceSuggestion>();
  for (const entry of index.entriesById.get(id) ?? []) {
    for (const { text: heading } of entry.headings) {
      const key = heading.toLowerCase();
      // A link leads to the first of several equal headings, so list them once.
      if (key.includes(query) && !/[|[\]]/.test(heading) && !items.has(key)) {
        items.set(key, { entry, heading, insertText: heading + ending });
      }
    }
  }
  return {
    start: offset - typed.length,
    end: offset + (rest ? rest[1]!.length + (rest[2] === ']]' ? 2 : 0) : 0),
    items: [...items.values()],
  };
}

/**
 * Suggests entries for a reference field, by the types that it accepts, or for a `[[` link. After
 * the `#` of a link, it suggests headings.
 */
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
    const { isMany } = field.reference;
    const query = text.slice(field.start, offset);
    // A list written on the line of its field needs brackets to stay a list.
    const needsBrackets = isMany && field.before !== undefined && !field.before.trim();
    return {
      start: field.start,
      end: field.end,
      items: suggest(index, query, field.reference).map((entry) =>
        ({ entry, insertText: needsBrackets ? '[' + entry.id + ']' : entry.id })),
    };
  }
  const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
  const link = /\[\[([^[\]|#]*)(?:#([^[\]|]*))?$/.exec(line);
  if (!link) {
    return undefined;
  }
  const query = link[1]!;
  if (link[2] !== undefined) {
    return suggestSections(text, offset, index, query.trim(), link[2]);
  }
  const rest = /^([^[\]|#\r\n]*?)(\\?\||#|\]\])/.exec(text.slice(offset));
  // A heading or text that the author already wrote stays as it is.
  const hasMore = rest !== null && rest[2] !== ']]';
  const separator = isInTable(text, offset) ? '\\|' : '|';
  return {
    start: offset - query.length,
    end: offset + (rest ? rest[1]!.length + (hasMore ? 0 : 2) : 0),
    items: suggest(index, query).filter(({ id }) => isLinkableId(id)).map((entry) => {
      const name = entry.name.replace(/[[\]|\r\n]+/g, ' ');
      const label = entry.name === entry.id ? '' : separator + name;
      return { entry, insertText: hasMore ? entry.id : entry.id + label + ']]' };
    }),
  };
}
