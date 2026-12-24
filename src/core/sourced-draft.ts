import { posix } from 'node:path';

export interface DraftSource {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  label: string;
  /** Line of the quoted text, counted from 1. */
  line?: number;
}

/** Headings that mark the author's guesses, which are never part of the settled facts. */
export const GUESS_HEADINGS: readonly string[] = ['猜想（未定案）', 'Guesses (not settled)'];

function linkTo(directory: string, { path, label, line }: DraftSource): string {
  const target = posix.relative(directory, path).split('/')
    .map((part) => encodeURIComponent(part).replace(/[()]/g, (char) =>
      '%' + char.charCodeAt(0).toString(16)))
    .join('/');
  const text = label.replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&');
  return '[' + text + '](' + target + (line === undefined ? '' : '#L' + line) + ')';
}

/** Keeps the quoted words exactly, links back to them and separates later guesses. */
export function renderSourcedDraft(
  directory: string,
  language: string,
  source: DraftSource,
  text: { quote?: string; idea?: string },
): string {
  const isChinese = /^zh/i.test(language);
  const quote = text.quote?.split(/\r?\n/).map((line) => line ? '> ' + line : '>').join('\n');
  return [
    quote,
    text.idea?.trim(),
    (isChinese ? '來源：' : 'Source: ') + linkTo(directory, source),
    '## ' + GUESS_HEADINGS[isChinese ? 0 : 1],
  ].filter(Boolean).join('\n\n');
}
