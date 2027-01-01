import { RESERVED_FIELDS } from './project-config';
import type { ProjectIndex } from './project-index';
import { isRelationType } from './relation-kinds';
import { listStoryFields } from './story-fields';

export interface FieldSuggestion {
  field: string;
  /** The type whose entries the field holds. Empty when any type fits. */
  target?: string;
  /** Further types that the field accepts. */
  also?: readonly string[];
  /** Set when something comes next that can be suggested at once: IDs, a kind or a fixed word. */
  shape?: 'one' | 'many' | 'kind' | 'value';
  /** The field holds a list, which is written in brackets. */
  isList?: true;
}

export interface FieldSuggestions {
  /** Offsets of the text that an accepted suggestion replaces. */
  start: number;
  end: number;
  items: FieldSuggestion[];
}

// Written by commands, or without a meaning for authors.
const HIDDEN = new Set(['former_names', 'summary_hash', '__proto__']);

/** Suggests the fields that the entry does not have yet, at the start of a front matter line. */
export function suggestFields(
  text: string,
  offset: number,
  { config }: Pick<ProjectIndex, 'config'>,
): FieldSuggestions | undefined {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) {
    return undefined;
  }
  const first = text.indexOf('\n') + 1;
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const typed = text.slice(start, offset);
  const rest = /^[^\r\n]*/.exec(text.slice(offset))![0];
  // A name that already has a colon, or a value, stays as it is.
  if (start < first || !/^[^\s:#[\]{}"',-]*$/.test(typed) || !/^\w*[ \t]*$/.test(rest)) {
    return undefined;
  }
  const closing = /^---[ \t]*\r?$/m.exec(text.slice(first));
  if (closing && offset >= first + closing.index) {
    return undefined;
  }
  const header = text.slice(first, closing ? first + closing.index : undefined);
  const present = new Set(
    [...header.matchAll(/^([^\s#:-][^:\r\n]*):(?=\s|$)/gm)].map(([, key]) => key));
  const type = /^type:[ \t]*["']?([^\s"'#]+)/m.exec(header)?.[1];
  const { references: declared = [], attitudes = [], sharedValues = [], fields = [] } =
    config.types.find(({ key }) => key === type) ?? {};
  const isRelation = isRelationType({ references: declared });
  const items = new Map<string, FieldSuggestion>();
  const add = (item: FieldSuggestion) => {
    if (!present.has(item.field) && !items.has(item.field)) {
      items.set(item.field, item);
    }
  };
  for (const { field, target, also, isMany } of declared) {
    add({ field, target, ...(also ? { also } : {}), shape: isMany ? 'many' : 'one' });
  }
  if (isRelation) {
    add({ field: 'kind', shape: 'kind' });
    add({ field: 'mutual' });
    add({ field: 'applies_to_members', shape: 'value' });
  }
  sharedValues.forEach(({ key }) => add({ field: key }));
  if (attitudes.length) {
    add({ field: 'attitudes' });
  }
  if (declared.some(({ isStoryOrder }) => isStoryOrder)) {
    add({ field: 'loop_start', shape: 'value' });
  }
  for (const { path } of listStoryFields(config, type)) {
    // These hold lists of mappings, which the author lays out.
    add({ field: path.split('.')[0]! });
  }
  for (const { field, values, isMany } of fields) {
    add({ field, ...(values ? { shape: 'value' } : {}), ...(isMany ? { isList: true } : {}) });
  }
  const character = config.types.find(({ key }) => key === 'character')?.key ?? '';
  add({ field: config.nameField });
  for (const field of [...RESERVED_FIELDS, ...config.searchFields]) {
    if (!HIDDEN.has(field)) {
      add(field === 'known_by' ? { field, target: character, shape: 'many' } : { field });
    }
  }
  const query = typed.toLowerCase();
  return {
    start,
    end: offset + /^\w*/.exec(rest)![0].length,
    items: [...items.values()].filter(({ field }) => field.toLowerCase().includes(query)),
  };
}
