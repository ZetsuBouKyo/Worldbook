import { renderSourceLink } from './source-link';
import type { DraftSource } from './source-link';

export const MEMO_DIRECTORY = '.worldbook';
export const MEMO_PATH = MEMO_DIRECTORY + '/memo.md';

export function renderMemoHeading(language: string): string {
  return /^zh/i.test(language) ? '# 創作備忘\n' : '# Writing memo\n';
}

/** Renders one list item. The date is local, in the form YYYY-MM-DD. */
export function renderMemoItem(date: Date, text: string, source?: DraftSource): string {
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
  const link = source ? ' (' + renderSourceLink(MEMO_DIRECTORY, source) + ')' : '';
  return '- ' + day + ' ' + text.replace(/\s*[\r\n]+\s*/g, ' ').trim() + link;
}
