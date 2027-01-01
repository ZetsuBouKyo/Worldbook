import { escapeHtml } from './html';
import type { ProjectIndex } from './project-index';
import type { QueryItem } from './query-page';
import type { QueryResult, QueryRow } from './query-run';
import { isRecord, QueryLink, QueryRecord, toText } from './query-values';
import type { QueryValue } from './query-values';

export interface QueryPageText {
  /** Heading of the column with the entries. */
  entry: string;
  /** Shown when nothing matches. */
  empty: string;
}

/**
 * Writes a result as HTML. Every value is escaped, so entries cannot add tags or commands to a page.
 * `getLink` returns the address of an entry, seen from the page with the query.
 */
export function renderQueryResult(
  { kind, showsEntry, groupTitle, titles, rows }: QueryResult,
  index: Pick<ProjectIndex, 'entriesById'>,
  text: QueryPageText,
  getLink: (entry: QueryItem) => string,
): string {
  if (!rows.length) {
    return `<p><em>${escapeHtml(text.empty)}</em></p>`;
  }
  const renderLink = (entry: QueryItem, label = entry.name) => {
    const link = escapeHtml(getLink(entry));
    return `<a href="${link}" data-href="${link}" title="${escapeHtml(entry.path)}">` +
      `${escapeHtml(label)}</a>`;
  };
  const renderValue = (value: QueryValue, row: QueryRow): string => {
    if (value === null) {
      return '-';
    }
    if (value instanceof QueryLink) {
      return renderLink(value.entry, value.label);
    }
    if (value instanceof QueryRecord) {
      return value.entry ? renderLink(value.entry) : renderValue(value.toObject(), row);
    }
    if (Array.isArray(value)) {
      return value.length > 1
        ? `<ul>${value.map((item) => `<li>${renderValue(item, row)}</li>`).join('')}</ul>`
        : value.length ? renderValue(value[0]!, row) : '';
    }
    if (isRecord(value)) {
      return `<ul>${Object.entries(value).map(([key, item]) =>
        `<li>${escapeHtml(key)}: ${renderValue(item, row)}</li>`).join('')}</ul>`;
    }
    // IDs of other entries say little on their own. The entry's own ID stays readable.
    const [target, ...others] = typeof value === 'string' && value !== row.entry?.id
      ? index.entriesById.get(value) ?? [] : [];
    return target && !others.length
      ? renderLink(target)
      : escapeHtml(toText(value)).replace(/\r?\n/g, '<br>');
  };
  if (kind === 'list') {
    return `<ul>${rows.map((row) => {
      const parts = [
        ...showsEntry ? [renderValue(row.key, row)] : [],
        ...row.values.map((value) => renderValue(value, row)),
      ];
      return `<li>${parts.join(': ')}</li>`;
    }).join('')}</ul>`;
  }
  const heads = [...showsEntry ? [`${groupTitle ?? text.entry} (${rows.length})`] : [], ...titles];
  return '<table><thead><tr>' + heads.map((head) => `<th>${escapeHtml(head)}</th>`).join('') +
    '</tr></thead><tbody>' + rows.map((row) => '<tr>' +
      (showsEntry ? `<td>${renderValue(row.key, row)}</td>` : '') +
      row.values.map((value) => `<td>${renderValue(value, row)}</td>`).join('') + '</tr>')
      .join('') + '</tbody></table>';
}
