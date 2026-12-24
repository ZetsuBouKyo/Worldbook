import * as vscode from 'vscode';
import { getEntryExcerpt } from '../core/entry-name';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';

/** Name shown in lists and hints. Unnamed drafts show their first line of prose. */
export function getEntryLabel(entry: IndexedEntry): string {
  const excerpt = entry.name === entry.id ? getEntryExcerpt(entry.body) : undefined;
  return excerpt ? vscode.l10n.t('Unnamed: {0}', excerpt) : entry.name;
}

export function getTypeLabel(entry: IndexedEntry, index: ProjectIndex): string | undefined {
  return index.config.types.find(({ key }) => key === entry.type)?.label;
}
