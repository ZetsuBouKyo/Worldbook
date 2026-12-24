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

// Fenced code, HTML comments and inline code, whichever starts first. An unclosed fence or
// comment runs to the end. Inline code cannot continue past an empty line.
const NOT_PROSE = new RegExp([
  /^[ \t>]*(?<fence>`{3,}(?=[^`\r\n]*$)|~{3,})[^\r\n]*(?:[\s\S]*?^[ \t>]*\k<fence>[`~]*[ \t]*$|[\s\S]*)/,
  /<!--(?:[\s\S]*?-->|[\s\S]*)/,
  /(?<![\\`])(?<code>`+)(?!`)(?:(?!\n[ \t]*\r?\n)[\s\S])*?(?<!`)\k<code>(?!`)/,
].map(({ source }) => source).join('|'), 'gm');

/** Blanks out code and HTML comments, keeping every offset the same. */
export function maskNonProse(text: string): string {
  return text.replace(NOT_PROSE, (part) => ' '.repeat(part.length));
}
