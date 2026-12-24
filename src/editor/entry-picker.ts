import * as vscode from 'vscode';
import { searchEntries } from '../core/entry-search';
import type { SearchMatch } from '../core/entry-search';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';

interface EntryItem extends vscode.QuickPickItem {
  entry: IndexedEntry;
}

function toItem({ entry, field, key, value }: SearchMatch, index: ProjectIndex): EntryItem {
  const { l10n } = vscode;
  const reason = field === 'alias'
    ? l10n.t('Alias: {0}', value)
    : field === 'former-name'
      ? l10n.t('Former name: {0}', value)
      : field === 'search-field'
        ? key + ': ' + value
        : field === 'text' ? l10n.t('Text: {0}', value) : undefined;
  const label = getEntryLabel(entry);
  return {
    entry,
    label,
    description: [getTypeLabel(entry, index), label === entry.id ? undefined : entry.id]
      .filter(Boolean).join(' · '),
    detail: [reason, entry.path].filter(Boolean).join(' · '),
    // The core decides what matches. Without this, the editor would hide alias matches.
    alwaysShow: true,
  };
}

/** Lets the author choose one entry of a single project. Nothing is chosen automatically. */
export function pickEntry(
  projectName: string,
  index: ProjectIndex,
  query: string,
  types?: readonly string[],
): Promise<IndexedEntry | undefined> {
  const { window, l10n } = vscode;
  const picker = window.createQuickPick<EntryItem>();
  const refresh = () => {
    picker.items = searchEntries(index, picker.value)
      .filter(({ entry }) => !types || types.includes(entry.type ?? ''))
      .map((match) => toItem(match, index));
  };
  picker.title = l10n.t('Search entries in {0}', projectName);
  picker.placeholder = l10n.t('Type a name, alias, former name, ID or words from the text');
  picker.value = query;
  refresh();
  return new Promise((resolve) => {
    picker.onDidChangeValue(refresh);
    picker.onDidAccept(() => {
      const [choice] = picker.selectedItems;
      if (choice) {
        resolve(choice.entry);
        picker.hide();
      }
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}
