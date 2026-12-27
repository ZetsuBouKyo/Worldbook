import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml';
import { readFrontMatter } from './entry';
import type { NameStatus } from './entry-parser';
import type { TextChange } from './summary-hash';

export interface Rename {
  nameField: string;
  name: string;
  nameStatus: NameStatus;
  /** Name to add to `former_names`. */
  formerName?: string;
}

export function toFields(source: string): Record<string, unknown> | undefined {
  const doc = parseDocument(source);
  const data: unknown = doc.errors.length ? undefined : doc.toJS();
  return data && typeof data === 'object' && !Array.isArray(data)
    ? data as Record<string, unknown>
    : undefined;
}

/** Writes a value on one line, quoted when YAML needs it. */
export function toYaml(value: string, isInList = false): string {
  const text = stringify(value, { lineWidth: 0 }).trimEnd();
  // Inside brackets these characters would end or split the item.
  return isInList && /^[^"'].*[,[\]{}]/.test(text) ? JSON.stringify(value) : text;
}

/**
 * Changes only the name fields of the front matter, so that comments and other fields stay as
 * written. Returns undefined when the present form cannot be changed safely.
 */
export function renameEntry(markdown: string, rename: Rename): TextChange | undefined {
  const header = readFrontMatter(markdown);
  const before = header && toFields(header.source);
  if (!header || !before) {
    return undefined;
  }
  const { source, offset } = header;
  const doc = parseDocument(source);
  if (!isMap(doc.contents)) {
    return undefined;
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const edits: { start: number; end: number; text: string }[] = [];
  const added: string[] = [];

  const set = (key: string, value: string) => {
    const node = doc.get(key, true);
    if (!doc.has(key)) {
      added.push(key + ': ' + toYaml(value) + newline);
    } else if (isScalar(node) && node.range) {
      const [start, end] = node.range;
      // An empty field has no space after its colon yet.
      const space = source[start - 1] === ':' ? ' ' : '';
      edits.push({ start, end, text: space + toYaml(value) });
    }
  };
  set(rename.nameField, rename.name);
  set('name_status', rename.nameStatus);

  const former = before.former_names ?? [];
  if (rename.formerName !== undefined && !Array.isArray(former)) {
    return undefined;
  }
  const isAdded = rename.formerName !== undefined && Array.isArray(former) &&
    !former.includes(rename.formerName);
  if (isAdded) {
    const node = doc.get('former_names', true);
    const value = toYaml(rename.formerName!, true);
    if (isSeq(node) && node.range && node.flow) {
      const end = source.lastIndexOf(']', node.range[1]);
      edits.push({ start: end, end, text: (node.items.length ? ', ' : '') + value });
    } else if (isSeq(node) && node.range) {
      const start = source.lastIndexOf('\n', node.range[0]) + 1;
      const indent = source.slice(start, node.range[0]);
      edits.push({ start, end: start, text: indent + '- ' + value + newline });
    } else if (!doc.has('former_names')) {
      added.push('former_names: [' + value + ']' + newline);
    } else if (isScalar(node) && node.range) {
      const [start, end] = node.range;
      edits.push({ start, end, text: (source[start - 1] === ':' ? ' ' : '') + '[' + value + ']' });
    }
  }

  let text = source;
  for (const { start, end, text: replacement } of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + replacement + text.slice(end);
  }
  text += added.join('');
  // Read the result again, so that an unusual way of writing never damages the entry.
  const after = toFields(text);
  const names = after?.former_names;
  const expected = {
    ...before, [rename.nameField]: rename.name, name_status: rename.nameStatus,
    ...(isAdded ? { former_names: names } : {}),
  };
  const hasFormer = !isAdded || Array.isArray(names) && names.length === (former as []).length + 1 &&
    [...former as [], rename.formerName].every((name) => names.includes(name));
  return after && hasFormer && isDeepStrictEqual(after, expected)
    ? { start: offset, end: offset + source.length, text }
    : undefined;
}
