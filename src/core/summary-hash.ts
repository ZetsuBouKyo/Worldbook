import { createHash } from 'node:crypto';
import { readFrontMatter } from './entry';

/** Fingerprint of the text a summary was confirmed for. Line endings do not change it. */
export function hashBody(body: string): string {
  const text = body.replace(/\r\n/g, '\n').trim();
  return 'sha256-' + createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** Fingerprint of a whole entry, for noticing any later change. */
export function hashEntry({ frontMatter, body }: { frontMatter: string; body: string }): string {
  return hashBody(frontMatter + '---\n' + body);
}

export interface TextChange {
  start: number;
  end: number;
  text: string;
}

/** Records that the summary fits the present text. All other content stays untouched. */
export function confirmSummary(markdown: string): TextChange | undefined {
  const header = readFrontMatter(markdown);
  if (!header) {
    return undefined;
  }
  const line = 'summary_hash: ' + hashBody(header.body);
  const existing = /^summary_hash:[^\r\n]*/m.exec(header.source);
  if (existing) {
    const start = header.offset + existing.index;
    return { start, end: start + existing[0].length, text: line };
  }
  const end = header.offset + header.source.length;
  return { start: end, end, text: line + (markdown.includes('\r\n') ? '\r\n' : '\n') };
}
