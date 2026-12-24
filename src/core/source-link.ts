import { posix } from 'node:path';

export interface DraftSource {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  label: string;
  /** Line of the quoted text, counted from 1. */
  line?: number;
}

/** Links from a file in `directory` to the source, relative to the project root. */
export function renderSourceLink(directory: string, { path, label, line }: DraftSource): string {
  const target = posix.relative(directory, path).split('/')
    .map((part) => encodeURIComponent(part).replace(/[()]/g, (char) =>
      '%' + char.charCodeAt(0).toString(16)))
    .join('/');
  const text = label.replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&');
  return '[' + text + '](' + target + (line === undefined ? '' : '#L' + line) + ')';
}
