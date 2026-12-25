import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import type { ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';

/** Renders a link that the preview opens, or marked text when no entry has the ID. */
export function renderEntryLink(
  id: string,
  index: ProjectIndex,
  { label, section, written = id }: { label?: string; section?: string; written?: string } = {},
): string {
  const entry = index.entriesById.get(id)?.[0];
  if (!entry) {
    const title = vscode.l10n.t('No entry in this project has the ID "{0}".', id);
    return `<span class="missing" title="${escapeHtml(title)}">` +
      `${escapeHtml(label || written)}</span>`;
  }
  const title = [getEntryLabel(entry), section, getTypeLabel(entry, index), id]
    .filter(Boolean).join(' · ');
  return `<a class="entry" href="#" data-entry="${escapeHtml(id)}" ` +
    (section ? `data-section="${escapeHtml(section)}" ` : '') +
    `title="${escapeHtml(title)}">${escapeHtml(label || getEntryLabel(entry))}</a>`;
}
