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
