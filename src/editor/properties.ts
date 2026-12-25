import { isGeneratedId } from '../core/entry';
import { escapeHtml } from '../core/html';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { readProperties } from '../core/properties';
import type { PropertyValue } from '../core/properties';
import { renderEntryLink } from './entry-link';

/** Renders every field of the front matter. */
export function renderProperties(entry: IndexedEntry, index: ProjectIndex): string {
  const declared = ['known_by', ...entry.references.map(({ field }) => field)];

  function renderValue(value: PropertyValue, isReference: boolean): string {
    if ('items' in value) {
      return value.items.length
        ? `<ul>${value.items.map((item) =>
          `<li>${renderValue(item, isReference)}</li>`).join('')}</ul>`
        : renderValue({ text: '' }, false);
    }
    if ('fields' in value) {
      return value.fields.length
        ? `<dl>${value.fields.map((field) => `<div><dt>${escapeHtml(field.key)}</dt>` +
          `<dd>${renderValue(field.value, false)}</dd></div>`).join('')}</dl>`
        : renderValue({ text: '' }, false);
    }
    const { text } = value;
    if (!text.trim()) {
      return '<span class="empty">—</span>';
    }
    // Other values follow the name hints of the editor: they only count when an entry has the ID.
    const id = text.trim();
    return isReference || isGeneratedId(id) && index.entriesById.has(id)
      ? renderEntryLink(id, index)
      : `<span class="value">${escapeHtml(text)}</span>`;
  }

  const rows = readProperties(entry.frontMatter).map(({ key, value }) =>
    `<tr><th scope="row">${escapeHtml(key)}</th><td>` +
    // The entry's own ID would only link to itself.
    (key === 'id' && 'text' in value
      ? `<span class="value">${escapeHtml(value.text)}</span>`
      : renderValue(value, declared.includes(key))) + '</td></tr>');
  return `<table><tbody>${rows.join('')}</tbody></table>`;
}
