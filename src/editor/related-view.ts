import * as vscode from 'vscode';
import { describeNumbers, describeRange } from '../context/number-text';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { isInCategory, listCategoryFilters } from '../core/relation-kinds';
import type { CategoryFilter } from '../core/relation-kinds';
import { getMemberRole } from '../narrative/groups';
import type { GroupMember } from '../narrative/groups';
import type { InheritedRelation } from '../narrative/inherited';
import { getSharedNumbers, listCharacterNumbers } from '../narrative/numbers';
import type { CharacterNumber } from '../narrative/numbers';
import { getRelationState } from '../narrative/relation-state';
import type { Relationship } from '../narrative/relation-state';
import { groupRelations } from '../narrative/relations';
import { createTimeline } from '../narrative/story-position';
import type { Timeline } from '../narrative/story-position';
import { findDocumentEntry } from './active-entry';
import type { ProjectEntry } from './active-entry';
import { describeCategory, describeRelationState, getSideLabel } from './context-labels';
import type { ContextView } from './context-view';
import { getEntryLabel, getTypeLabel } from './entry-label';
import type { LiveProjects } from './live-projects';

interface Group {
  label: string;
  items: Related[];
}

interface Related extends ProjectEntry {
  label: string;
  description: string;
  /** Members of the group at the other end. */
  members?: Related[];
}

export type RelatedNode = Group | Related;

/** Shows who is at the other end, for example `trusts → harbor master`. */
function describeRelationship(
  { entry, others, isOutgoing, isMutual, kind, role }: Relationship,
  name = others.map(getEntryLabel).join(', ') || '—',
): string {
  return [
    kind ?? getEntryLabel(entry), isMutual ? '↔' : isOutgoing ? '→' : '←',
    role ? vscode.l10n.t('{0} ({1})', name, role) : name,
  ].join(' ');
}

/** The numbers of a relation, without those that only the replaced direction would share. */
export function describeInheritedNumbers(
  index: ProjectIndex, { entry, isPartial, isOnlyMembers }: InheritedRelation, getTime?: Timeline,
): string {
  const numbers = getSharedNumbers(index, entry, getTime)
    .filter(({ field }) => !isPartial && !isOnlyMembers || field.isByDirection);
  return describeNumbers(numbers, vscode.env.language);
}

/** Names the other end, or only its members when the group itself has a relation of its own. */
export function getInheritedLabel({ others: [other], isOnlyMembers }: InheritedRelation): string {
  const name = getEntryLabel(other!);
  return isOnlyMembers ? vscode.l10n.t('members of {0}', name) : name;
}

/** Tells when a relation holds. A project that records no time gets no such words. */
export function describeTime(
  { entry, start, end, isOrderUndecided }: Relationship, index: ProjectIndex, getTime?: Timeline,
): string[] {
  const { l10n } = vscode;
  const state = getTime && getRelationState(index, entry, getTime);
  const words = [
    ...(state ? [describeRelationState(state)] : []),
    ...(isOrderUndecided ? [l10n.t('Order not decided')] : []),
    ...(start ? [l10n.t('since {0}', getEntryLabel(start))] : []),
    ...(end ? [l10n.t('until {0}', getEntryLabel(end))] : []),
  ];
  return [...new Set(words)];
}

/** Shows a number with its other end, for example `affection 20 → harbor master`. */
function describeNumber({ field, value, other, direction }: CharacterNumber): string {
  return [
    field.label, ...(value === undefined ? [] : [value]),
    { from: '→', to: '←', both: '↔' }[direction], getEntryLabel(other),
  ].join(' ');
}

export function describeNumberSource({ field, value, since, isRepeated }: CharacterNumber): string {
  const { l10n } = vscode;
  return [
    isRepeated ? l10n.t('Recorded more than once') : value === undefined ? l10n.t('Undecided') : '',
    describeRange(field, vscode.env.language),
    since ? l10n.t('since {0}', getEntryLabel(since)) : '',
  ].filter(Boolean).join(' · ');
}

/** Lists what the entry in the active editor refers to, and what refers to it. */
export class RelatedView implements vscode.TreeDataProvider<RelatedNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private document = vscode.window.activeTextEditor?.document;
  private category?: CategoryFilter;
  private readonly view: vscode.TreeView<RelatedNode>;

  constructor(
    context: vscode.ExtensionContext,
    private readonly projects: LiveProjects,
    /** Holds the story position that the author chose. */
    private readonly background: ContextView,
  ) {
    this.view = vscode.window.createTreeView('worldbook.related', { treeDataProvider: this });
    context.subscriptions.push(
      this.changed,
      this.view,
      vscode.commands.registerCommand('worldbook.filterRelations', () => this.pickCategory()),
      projects.onDidUpdate(() => this.changed.fire()),
      background.onDidChangeTreeData(() => this.changed.fire()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last entry while the focus is in a panel or this view.
        if (editor) {
          this.document = editor.document;
          this.changed.fire();
        }
      }),
    );
  }

  /** Only lists relations of one category, or all of them again. */
  setCategory(category?: CategoryFilter): void {
    this.category = category;
    this.view.description = category && describeCategory(category);
    this.changed.fire();
  }

  private async pickCategory(): Promise<void> {
    const { l10n, window } = vscode;
    const found = await findDocumentEntry(this.projects, this.document);
    const filters = found ? listCategoryFilters(found.index.config) : [];
    if (!filters.length) {
      // A filter of another project must not stay without a way to remove it.
      this.setCategory();
      void window.showInformationMessage(
        l10n.t('No kind of relationship has "categories" in .worldbook/config.yaml yet.'));
      return;
    }
    const picked = await window.showQuickPick([
      { label: l10n.t('All categories'), filter: undefined },
      ...filters.map((filter) => ({ label: describeCategory(filter), filter })),
    ], { placeHolder: l10n.t('Choose which relationships to list') });
    if (picked) {
      this.setCategory(picked.filter);
    }
  }

  async getChildren(node?: RelatedNode): Promise<RelatedNode[]> {
    if (node) {
      return 'items' in node ? node.items : node.members ?? [];
    }
    const found = await findDocumentEntry(this.projects, this.document);
    if (!found) {
      return [];
    }
    const { l10n } = vscode;
    const { folder, index } = found;
    const { position, positionSide } = this.background.getTask(folder);
    const places = position === undefined ? [] : index.entriesById.get(position) ?? [];
    const place = places.length === 1 ? places[0] : undefined;
    const getTime = place && createTimeline(index, place, positionSide);
    const { relationships, inherited, members, related } =
      groupRelations(index, found.entry, getTime);
    const isListed = ({ entry }: Relationship) => isInCategory(index.config, entry, this.category);
    const list = (kind: typeof related[number]['kind']) => related
      .filter((item) => item.kind === kind).map(({ entry, field }): Related => ({
        folder, index, entry, label: getEntryLabel(entry),
        description: [getTypeLabel(entry, index), field].filter(Boolean).join(' · '),
      }));
    const toMember = ({ entry, via, relation }: GroupMember): Related => ({
      folder, index, entry, label: getEntryLabel(entry),
      description: [
        getTypeLabel(entry, index), relation && getMemberRole(index, relation),
        via && l10n.t('through {0}', getEntryLabel(via)),
      ].filter(Boolean).join(' · '),
    });
    const toMembers = (entries: readonly IndexedEntry[] = []) =>
      entries.length ? { members: entries.map((entry) => toMember({ entry })) } : {};
    /** Whether the members of the current group take over its own relation. */
    const isForMembers = ({ entry, isOutgoing }: Relationship) => entry.appliesToMembers &&
      ['both', isOutgoing ? 'from' : 'to'].includes(entry.appliesToMembers.ends);
    const when = place && getTime && getEntryLabel(place) + ' · ' + getSideLabel(positionSide);
    return [
      {
        label: when ? l10n.t('Values at {0}', when) : l10n.t('Values'),
        items: listCharacterNumbers(index, found.entry, getTime).map((item) => ({
          folder, index, entry: item.source, label: describeNumber(item),
          description: describeNumberSource(item),
        })),
      },
      {
        label: when ? l10n.t('Relationships at {0}', when) : l10n.t('Relationships'),
        items: relationships.filter(isListed).map((item) => ({
          folder, index, entry: item.entry, label: describeRelationship(item),
          // A relation that has ended or is only an idea must not look like a present one.
          description: [
            ...describeTime(item, index, getTime),
            ...(item.replaces ?? [])
              .map((entry) => l10n.t('replaces "{0}"', getEntryLabel(entry))),
            isForMembers(item) && l10n.t('applies to the members'),
            item.kind && getEntryLabel(item.entry),
            item.entry.status === 'spec' ? undefined : item.entry.status,
          ].filter(Boolean).join(' · '),
          ...toMembers(item.members),
        })),
      },
      {
        label: when ? l10n.t('Relationships of its groups at {0}', when)
          : l10n.t('Relationships of its groups'),
        items: inherited.filter(isListed).map((item) => ({
          folder, index, entry: item.entry,
          label: describeRelationship(item, getInheritedLabel(item)),
          description: [
            l10n.t('through {0}', getEntryLabel(item.group)),
            describeInheritedNumbers(index, item, getTime), ...describeTime(item, index, getTime),
            item.kind && getEntryLabel(item.entry),
            item.entry.status === 'spec' ? undefined : item.entry.status,
          ].filter(Boolean).join(' · '),
          ...toMembers(item.members),
        })),
      },
      {
        label: l10n.t('Members'),
        items: members.filter(({ via }) => !via).map(toMember),
      },
      {
        label: l10n.t('Members through other groups'),
        items: members.filter(({ via }) => via).map(toMember),
      },
      { label: l10n.t('References'), items: list('reference') },
      { label: l10n.t('Links in the text'), items: list('link') },
      { label: l10n.t('Referenced by'), items: list('backlink') },
    ].filter(({ items }) => items.length);
  }

  getTreeItem(node: RelatedNode): vscode.TreeItem {
    const { l10n } = vscode;
    if ('items' in node) {
      return new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
    }
    const { entry, folder, members } = node;
    const item = new vscode.TreeItem(node.label, members
      ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.description = node.description;
    item.tooltip = entry.path;
    item.contextValue = 'entry';
    item.command = {
      command: 'vscode.open',
      title: l10n.t('Open source'),
      arguments: [vscode.Uri.joinPath(folder.uri, entry.path)],
    };
    return item;
  }
}
