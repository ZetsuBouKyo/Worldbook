import { maskNonProse, trimAt } from './wikilinks';

/** Offsets cover the text of the heading, without the `#` marks. */
export interface HeadingToken {
  text: string;
  start: number;
  end: number;
}

/** Lists the headings written with `#`, skipping code and HTML comments. */
export function findHeadings(text: string): HeadingToken[] {
  return [...maskNonProse(text).matchAll(/^ {0,3}#{1,6}(?=[ \t])/gm)].map((match) => {
    const start = match.index + match[0].length;
    // Read the author's text again, because the mask also blanks inline code inside headings.
    const line = /[^\r\n]*/y;
    line.lastIndex = start;
    const written = line.exec(text)![0]
      .replace(/<!--.*?(?:-->|$)/g, (comment) => ' '.repeat(comment.length))
      .replace(/[ \t]+#+[ \t]*$/, '');
    return trimAt(written, start);
  }).filter((heading) => heading.text);
}

/** Finds the first heading that a link names. Letter case does not matter. */
export function findSection<T extends { text: string }>(
  headings: readonly T[],
  section: string,
): T | undefined {
  const key = section.trim().toLowerCase();
  return headings.find(({ text }) => text.toLowerCase() === key);
}
