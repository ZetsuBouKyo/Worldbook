import * as vscode from 'vscode';
import { filterEntries, listSearched, listTags } from '../core/entry-filter';
import type { EntryFilter } from '../core/entry-filter';
import { listStatuses } from '../core/entry-parser';
import type { NameStatus } from '../core/entry-parser';
import { NAME_STATUSES, STATUSES } from '../core/fixed-values';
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

/** Statuses that a type declares have no other name than their own. */
function getStatusLabel(status: string): string {
  const { l10n } = vscode;
  const labels: Record<string, string> = {
    idea: l10n.t('Idea'), draft: l10n.t('Draft'), spec: l10n.t('Settled'),
    deprecated: l10n.t('Deprecated'), unnamed: l10n.t('Unnamed'),
    temporary: l10n.t('Temporary name'), confirmed: l10n.t('Final name'),
  };
  return Object.hasOwn(labels, status) ? labels[status]! : status;
}

/** Says in words what the filter keeps, or returns nothing without a filter. */
export function describeFilter(filter: EntryFilter, index: ProjectIndex): string {
  const target = filter.refersTo === undefined
    ? undefined
    : index.entriesById.get(filter.refersTo)?.[0];
  return [
    (filter.types ?? []).map((key) =>
      index.config.types.find((type) => type.key === key)?.label ?? key),
    (filter.statuses ?? []).map(getStatusLabel),
    (filter.nameStatuses ?? []).map(getStatusLabel),
    (filter.tags ?? []).map((tag) => '#' + tag),
    filter.refersTo === undefined
      ? []
      : ['→ ' + (target ? getEntryLabel(target) : filter.refersTo)],
  ].filter(({ length }) => length).map((labels) => labels.join(' / ')).join(' · ');
}

/** Asks which entries to show. Cancelling returns undefined and keeps the present filter. */
export async function chooseFilter(
  projectName: string,
  index: ProjectIndex,
  current: EntryFilter = {},
): Promise<EntryFilter | undefined> {
  const { l10n, QuickPickItemKind, window } = vscode;
  type Item = vscode.QuickPickItem & {
    key?: 'types' | 'statuses' | 'nameStatuses' | 'tags' | 'refersTo'; value?: string;
  };
  const group = (
    label: string, key: 'types' | 'statuses' | 'nameStatuses' | 'tags',
    values: readonly string[], getLabel: (value: string) => string,
  ): Item[] => values.length
    ? [{ label, kind: QuickPickItemKind.Separator }, ...values.map((value) => ({
        label: getLabel(value), key, value,
        picked: (current[key] as readonly string[] | undefined)?.includes(value) ?? false,
      }))]
    : [];
  const types = index.config.types.filter(({ isSearched }) => isSearched);
  const statuses = [...new Set([...STATUSES, ...types.flatMap((type) => listStatuses(type))])];
  const items: Item[] = [
    ...group(l10n.t('Entry type'), 'types', types.map(({ key }) => key),
      (key) => types.find((type) => type.key === key)!.label),
    ...group(l10n.t('Status'), 'statuses', statuses, getStatusLabel),
    ...group(l10n.t('Name'), 'nameStatuses', NAME_STATUSES, getStatusLabel),
    ...group(l10n.t('Tags'), 'tags', listTags(index), (tag) => '#' + tag),
    { label: l10n.t('References'), kind: QuickPickItemKind.Separator },
    {
      label: l10n.t('Refers to an entry…'), key: 'refersTo',
      detail: l10n.t('For example, everything that belongs to one country'),
      picked: current.refersTo !== undefined,
    },
  ];
  const chosen = await window.showQuickPick(items, {
    title: l10n.t('Choose which entries to show'), canPickMany: true, matchOnDetail: true,
  });
  if (!chosen) {
    return undefined;
  }
  const values = (key: Item['key']) =>
    chosen.filter((item) => item.key === key).map(({ value }) => value!);
  const filter: EntryFilter = {
    types: values('types'), statuses: values('statuses'),
    nameStatuses: values('nameStatuses') as NameStatus[], tags: values('tags'),
  };
  if (!chosen.some(({ key }) => key === 'refersTo')) {
    return filter;
  }
  const target = await pickEntry(projectName, index, '');
  return target && { ...filter, refersTo: target.id };
}

/** Lets the author choose one entry of a single project. Nothing is chosen automatically. */
export function pickEntry(
  projectName: string,
  index: ProjectIndex,
  query: string,
  types?: readonly string[],
  filter?: EntryFilter,
): Promise<IndexedEntry | undefined> {
  const { window, l10n } = vscode;
  const picker = window.createQuickPick<EntryItem>();
  // Only the search command passes a filter, so only its picker offers to change it.
  let current = filter;
  let isFiltering = false;
  const title = l10n.t('Search entries in {0}', projectName);
  const refresh = () => {
    const description = current && describeFilter(current, index);
    picker.title = description ? title + ' · ' + description : title;
    picker.items = searchEntries(index, picker.value,
      listSearched(index, current ? filterEntries(index, current) : index.entries))
      .filter(({ entry }) => !types || types.includes(entry.type ?? ''))
      .map((match) => toItem(match, index));
  };
  picker.placeholder = l10n.t('Type a name, alias, former name, ID or words from the text');
  picker.value = query;
  if (current) {
    picker.buttons = [
      { iconPath: new vscode.ThemeIcon('filter'), tooltip: l10n.t('Filter by category') },
    ];
  }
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
    picker.onDidTriggerButton(async () => {
      // Another picker replaces this one, which must not count as cancelling.
      isFiltering = true;
      current = await chooseFilter(projectName, index, current) ?? current;
      isFiltering = false;
      refresh();
      picker.show();
    });
    picker.onDidHide(() => {
      if (isFiltering) {
        return;
      }
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}
