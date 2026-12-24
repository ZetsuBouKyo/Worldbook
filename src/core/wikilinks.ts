/** An ID in a document, as offsets into the text that was searched. */
export interface LinkToken {
  id: string;
  start: number;
  end: number;
  /** Text shown instead of the ID. */
  text?: string;
}

const WIKILINK = /\[\[([^[\]|\r\n]+)(\|[^[\]\r\n]*)?\]\]/g;

/** Lists `[[ID]]` and `[[ID|text]]` links with offsets into the given text. */
export function findWikilinks(text: string): LinkToken[] {
  return [...text.matchAll(WIKILINK)].map((match) => {
    const start = match.index + 2 + match[1]!.length - match[1]!.trimStart().length;
    const id = match[1]!.trim();
    return { id, start, end: start + id.length, text: match[2]?.slice(1) };
  }).filter(({ id }) => id);
}
