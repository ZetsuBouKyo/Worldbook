import { escapeHtml } from './html';
import { maskNonProse, replaceWikilinks } from './wikilinks';
import type { LinkToken } from './wikilinks';

export interface MarkedLink extends LinkToken {
  /** The link as the author wrote it. */
  written: string;
}

export interface MarkedText {
  /** Text in which a plain word stands for each link. */
  text: string;
  mark: string;
  links: MarkedLink[];
}

/**
 * Replaces `[[ ]]` links by plain words, so that a Markdown renderer neither splits them at `|` in
 * tables nor reads their text as Markdown. Links in code and comments stay as written.
 */
export function markLinks(body: string): MarkedText {
  let mark = 'wblink';
  while (body.includes(mark)) {
    mark += 'k';
  }
  const prose = maskNonProse(body);
  const links: MarkedLink[] = [];
  const text = replaceWikilinks(body, (link, written) =>
    link.id && prose[link.start] !== ' '
      ? mark + (links.push({ ...link, written }) - 1) + 'e'
      : written);
  return { text, mark, links };
}

/** Puts the links into the rendered text. `render` returns HTML. */
export function placeLinks(
  html: string,
  { mark, links }: MarkedText,
  render: (link: MarkedLink) => string,
): string {
  const restore = (part: string) => part.replace(new RegExp(mark + '(\\d+)e', 'g'),
    (_, position: string) => escapeHtml(links[Number(position)]!.written));
  // Indented code is only known after rendering. Links inside tags and code become text again.
  const parts = new RegExp([
    /<!--[\s\S]*?(?:-->|$)/,
    /<(pre|code)\b[\s\S]*?<\/\1>/,
    /<(?:"[^"]*"|'[^']*'|[^'">])*>/,
  ].map(({ source }) => source).join('|') + '|' + mark + '(\\d+)e', 'g');
  return html.replace(parts, (part, _, position: string | undefined) =>
    position === undefined ? restore(part) : render(links[Number(position)]!));
}
