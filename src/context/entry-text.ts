import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { isGuessHeading } from '../core/sourced-draft';
import { replaceWikilinks } from '../core/wikilinks';

/**
 * Returns the text that may leave the project: without guesses, comments, IDs or local paths.
 * The entry's own first heading is dropped, because the background prints the name.
 */
export function getShareableText(entry: IndexedEntry, index: ProjectIndex): string {
  const kept: string[] = [];
  let guessLevel = 0;
  let isFirstHeading = true;
  const body = entry.body.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const line of body.split('\n')) {
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      if (guessLevel && level <= guessLevel) {
        guessLevel = 0;
      }
      if (!guessLevel && isGuessHeading(heading[2] ?? '')) {
        guessLevel = level;
      }
      if (level === 1 && isFirstHeading) {
        isFirstHeading = false;
        continue;
      }
      if (!guessLevel) {
        kept.push('#'.repeat(Math.min(6, level + 2)) + ' ' + (heading[2] ?? ''));
      }
      continue;
    }
    if (!guessLevel) {
      kept.push(line);
    }
  }
  return toPlainLinks(kept.join('\n'), index)
    // A heading left without any text would only look like missing information.
    .replace(/^#{1,6} [^\n]*\n+(?=#{1,6} |$(?![\s\S]))/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Replaces project links by their text. IDs without text become the current name. Headings are
 * left out, because they may name a section of guesses.
 */
export function toPlainLinks(text: string, index: ProjectIndex): string {
  return replaceWikilinks(text, ({ id, text: label }) => {
    const matches = index.entriesById.get(id);
    return label || (matches?.length === 1 ? matches[0]!.name : id);
  })
    .replace(/!?\[((?:\\.|[^\]\\])*)\]\((?!https?:)(?:<[^>\n]*>|[^)\n]*)\)/g, '$1')
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*(?!https?:)\S.*$/gm, '');
}
