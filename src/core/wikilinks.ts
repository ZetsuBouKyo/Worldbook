/** An ID in a document, as offsets into the text that was searched. */
export interface LinkToken {
  id: string;
  start: number;
  end: number;
  /** Heading after the first `#`, with its own offsets. */
  section?: { text: string; start: number; end: number };
  /** Text shown instead of the ID. */
  text?: string;
}

const WIKILINK = /\[\[([^[\]|\r\n]+)(\|[^[\]\r\n]*)?\]\]/g;

/** Whether `[[ ]]` can hold the ID. The link syntax itself uses these characters. */
export function isLinkableId(id: string): boolean {
  return !/[#|[\]]/.test(id);
}

/** Trims the text and returns its new offsets. */
export function trimAt(text: string, offset: number): { text: string; start: number; end: number } {
  const trimmed = text.trim();
  const start = offset + text.length - text.trimStart().length;
  return { text: trimmed, start, end: start + trimmed.length };
}

function readLink(target: string, offset: number, label: string | undefined): LinkToken {
  // Without an ID in front there is nothing to split, so the whole text is reported as unknown.
  const hash = target.trimStart().startsWith('#') ? -1 : target.indexOf('#');
  const id = trimAt(hash === -1 ? target : target.slice(0, hash), offset);
  const section = hash === -1 ? undefined : trimAt(target.slice(hash + 1), offset + hash + 1);
  return {
    id: id.text,
    start: id.start,
    end: id.end,
    ...(section?.text ? { section } : {}),
    text: label?.slice(1),
  };
}

/** Lists `[[ID]]`, `[[ID#heading]]` and `[[ID|text]]` links with offsets into the given text. */
export function findWikilinks(text: string): LinkToken[] {
  return [...text.matchAll(WIKILINK)]
    .map((match) => readLink(match[1]!, match.index + 2, match[2]))
    .filter(({ id }) => id);
}

/** `render` also receives the link as it was written. */
export function replaceWikilinks(
  text: string,
  render: (link: LinkToken, written: string) => string,
): string {
  return text.replace(WIKILINK, (
    written: string, target: string, label: string | undefined, offset: number,
  ) => render(readLink(target, offset + 2, label), written));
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
