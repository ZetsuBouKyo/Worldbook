import type { EntryType } from './project-config';
import type { ProjectIndex } from './project-index';

/** The value of one front matter line. */
export interface FieldValue {
  type?: EntryType;
  /** The front matter, without the lines around it. */
  header: string;
  /** Offsets of the value, without a comment behind it. */
  start: number;
  end: number;
  value: string;
  lineStart: number;
}

/** One value of a field, which a list can hold several of. */
export interface FieldItem {
  field: string;
  type?: EntryType;
  /** Offsets of the value with its quotes, without a comment behind it. */
  start: number;
  end: number;
  /** `line` stands right after the field name, where a list still needs brackets. */
  place: 'line' | 'brackets' | 'dash';
}

const QUOTED = /^(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\r\n]|'')*')/;

/** Measures a value, up to a comment or, in brackets, up to the next item. */
function measure(text: string, isInBrackets: boolean): number {
  const quoted = QUOTED.exec(text);
  if (quoted) {
    return quoted[0].length;
  }
  const plain = (isInBrackets ? /^[^,[\]{}\r\n]*/ : /^[^\r\n]*/).exec(text)![0];
  return plain.replace(/(?:^|[ \t]+)#.*$/, '').trimEnd().length;
}

/** Finds the value at a position, in a field with one value or in either form of a list. */
export function findFieldItem(
  text: string, offset: number, { config }: Pick<ProjectIndex, 'config'>,
): FieldItem | undefined {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) {
    return undefined;
  }
  const first = text.indexOf('\n') + 1;
  const closing = /^---[ \t]*\r?$/m.exec(text.slice(first));
  const last = closing ? first + closing.index : text.length;
  if (offset < first || closing && offset >= last) {
    return undefined;
  }
  const header = text.slice(first, last);
  // The last field that begins before the cursor holds it.
  const key = [...header.matchAll(/^([^\s#:-][^:\r\n]*):(?=[ \t\r\n]|$)/gm)]
    .filter(({ index }) => first + index <= offset).at(-1);
  if (!key) {
    return undefined;
  }
  const typeKey = /^type:[ \t]*["']?([^\s"'#]+)/m.exec(header)?.[1];
  const type = config.types.find((item) => item.key === typeKey);
  const found = (start: number, length: number, place: FieldItem['place']) =>
    offset >= start && offset <= start + length
      ? { field: key[1]!, type, start, end: start + length, place } : undefined;
  /** Finds the value behind a space. An empty one begins at the cursor, apart from a comment. */
  const foundAfter = (space: number, start: number, place: FieldItem['place']) => {
    const length = measure(text.slice(start, last), false);
    return length ? found(start, length, place)
      : offset > space && offset <= start && text[offset] !== '#' ? found(offset, 0, place)
      : undefined;
  };
  const after = first + key.index + key[0].length;
  const gap = /^[ \t]*/.exec(text.slice(after, last))![0].length;
  const start = after + gap;
  if (text[start] === '[') {
    let at = start + 1;
    while (at <= last) {
      // Lists in brackets can go on in the next lines, with comments between them.
      at += /^(?:[ \t\r\n]|#[^\r\n]*(?=[\r\n]))*/.exec(text.slice(at, last))![0].length;
      const length = measure(text.slice(at, last), true);
      const item = found(at, length, 'brackets');
      if (item) {
        return item;
      }
      const next = /^(?:[ \t\r\n]|#[^\r\n]*(?=[\r\n]))*,/.exec(text.slice(at + length, last));
      if (!next || at + length + next[0].length > offset) {
        // An item that is still empty begins at the cursor, not at the next word.
        return !length && offset > start && offset < at && !text.slice(offset, at).includes('#')
          ? { field: key[1]!, type, start: offset, end: offset, place: 'brackets' } : undefined;
      }
      at += length + next[0].length;
    }
    return undefined;
  }
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  if (lineStart === first + key.index) {
    // The items of the lines below already are the value.
    const isList = /^[ \t]*(?:#[^\r\n]*)?\r?\n(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*[ \t]*-[ \t]/
      .test(text.slice(start, last));
    return gap && !isList ? foundAfter(after, start, 'line') : undefined;
  }
  const dash = /^([ \t]*-)[ \t]+/.exec(text.slice(lineStart, last));
  return dash
    ? foundAfter(lineStart + dash[1]!.length, lineStart + dash[0].length, 'dash') : undefined;
}

/** Finds the value of a top-level field. Undefined when the cursor is somewhere else. */
export function findFieldValue(
  text: string, offset: number, name: string, { config }: Pick<ProjectIndex, 'config'>,
): FieldValue | undefined {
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
  const line = /^[^\r\n]*/.exec(text.slice(lineStart))![0];
  const field = line.startsWith(name + ':')
    ? /^:[ \t]+/.exec(line.slice(name.length))?.[0] : undefined;
  if (!field) {
    return undefined;
  }
  const length = name.length + field.length;
  const value = line.slice(length).replace(/(?:^|[ \t]+)#.*$/, '').trimEnd();
  const start = lineStart + length;
  const end = start + value.length;
  return offset < start || offset > end
    ? undefined
    : { type: config.types.find((item) => item.key === key), header, start, end, value, lineStart };
}
