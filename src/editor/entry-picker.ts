import * as vscode from 'vscode';
import { getEntryExcerpt } from '../core/entry-name';
import { searchEntries } from '../core/entry-search';
import type { SearchMatch } from '../core/entry-search';
import type { ProjectConfig } from '../core/project-config';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';

interface EntryItem extends vscode.QuickPickItem {
  entry: IndexedEntry;
}

function toItem({ entry, field, value }: SearchMatch, config: ProjectConfig): EntryItem {
  const { l10n } = vscode;
  const type = config.types.find(({ key }) => key === entry.type)?.label;
  const reason = field === 'alias'
    ? l10n.t('Alias: {0}', value)
    : field === 'former-name'
      ? l10n.t('Former name: {0}', value)
      : field === 'text' ? l10n.t('Text: {0}', value) : undefined;
  const isUnnamed = entry.name === entry.id;
  const excerpt = isUnnamed ? getEntryExcerpt(entry.body) : undefined;
  return {
    entry,
    label: excerpt ? l10n.t('Unnamed: {0}', excerpt) : entry.name,
    description: [type, isUnnamed && !excerpt ? undefined : entry.id].filter(Boolean).join(' · '),
    detail: [reason, entry.path].filter(Boolean).join(' · '),
    // The core decides what matches. Without this, the editor would hide alias matches.
    alwaysShow: true,
  };
}

/** Lets the author choose one entry of a single project. Nothing is chosen automatically. */
export function pickEntry(
  projectName: string,
  config: ProjectConfig,
  index: ProjectIndex,
  query: string,
): Promise<IndexedEntry | undefined> {
  const { window, l10n } = vscode;
  const picker = window.createQuickPick<EntryItem>();
  const refresh = () => {
    picker.items = searchEntries(index, picker.value).map((match) => toItem(match, config));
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
