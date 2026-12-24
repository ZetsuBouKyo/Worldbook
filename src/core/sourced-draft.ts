import { renderSourceLink } from './source-link';
import type { DraftSource } from './source-link';

/** Headings that mark the author's guesses, which are never part of the settled facts. */
export const GUESS_HEADINGS: readonly string[] = ['猜想（未定案）', 'Guesses (not settled)'];

export function isGuessHeading(heading: string): boolean {
  return /^(?:猜想|guess(?:es)?)(?![\p{L}\p{N}])/iu.test(heading.trim());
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
    (isChinese ? '來源：' : 'Source: ') + renderSourceLink(directory, source),
    '## ' + GUESS_HEADINGS[isChinese ? 0 : 1],
  ].filter(Boolean).join('\n\n');
}
