/** Belongs to the author, who can adapt it to the project. Nothing depends on its content. */
export const REPLY_FORMAT = 'reply-format.md';

/** Drops notes to the author. An empty result means that no format is handed over. */
export function cleanReplyFormat(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/<!--(?:[\s\S]*?-->|[\s\S]*)/g, '')
    .replace(/\r\n/g, '\n').trim();
}
