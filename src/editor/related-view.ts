import * as vscode from 'vscode';
import { describeRange } from '../context/number-text';
import type { ProjectIndex } from '../core/project-index';
import type { GroupMember } from '../narrative/groups';
import { listCharacterNumbers } from '../narrative/numbers';
import type { CharacterNumber } from '../narrative/numbers';
import { getRelationState, groupRelations } from '../narrative/relations';
import type { Relationship } from '../narrative/relations';
import { createTimeline } from '../narrative/story-position';
import type { Timeline } from '../narrative/story-position';
import { findDocumentEntry } from './active-entry';
import type { ProjectEntry } from './active-entry';
import { describeRelationState, getSideLabel } from './context-labels';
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
}

export type RelatedNode = Group | Related;

/** Shows who is at the other end, for example `trusts → harbor master`. */
function describeRelationship({ entry, others, isOutgoing, isMutual, kind, role }: Relationship): string {
  const name = others.map(getEntryLabel).join(', ') || '—';
  return [
    kind ?? getEntryLabel(entry), isMutual ? '↔' : isOutgoing ? '→' : '←',
    role ? vscode.l10n.t('{0} ({1})', name, role) : name,
  ].join(' ');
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

  constructor(
    context: vscode.ExtensionContext,
    private readonly projects: LiveProjects,
    /** Holds the story position that the author chose. */
    private readonly background: ContextView,
  ) {
    const view = vscode.window.createTreeView('worldbook.related', { treeDataProvider: this });
    context.subscriptions.push(
      this.changed,
      view,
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

  async getChildren(node?: RelatedNode): Promise<RelatedNode[]> {
    if (node) {
      return 'items' in node ? node.items : [];
    }
    const found = await findDocumentEntry(this.projects, this.document);
    if (!found) {
      return [];
    }
    const { l10n } = vscode;
    const { folder, index } = found;
    const { relationships, members, related } = groupRelations(index, found.entry);
    const { position, positionSide } = this.background.getTask(folder);
    const places = position === undefined ? [] : index.entriesById.get(position) ?? [];
    const place = places.length === 1 ? places[0] : undefined;
    const getTime = place && createTimeline(index, place, positionSide);
    const list = (kind: typeof related[number]['kind']) => related
      .filter((item) => item.kind === kind).map(({ entry, field }): Related => ({
        folder, index, entry, label: getEntryLabel(entry),
        description: [getTypeLabel(entry, index), field].filter(Boolean).join(' · '),
      }));
    const toMember = ({ entry, via }: GroupMember): Related => ({
      folder, index, entry, label: getEntryLabel(entry),
      description: [
        getTypeLabel(entry, index), via && l10n.t('through {0}', getEntryLabel(via)),
      ].filter(Boolean).join(' · '),
    });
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
        items: relationships.map((item) => ({
          folder, index, entry: item.entry, label: describeRelationship(item),
          // A relation that has ended or is only an idea must not look like a present one.
          description: [
            ...describeTime(item, index, getTime),
            item.kind && getEntryLabel(item.entry),
            item.entry.status === 'spec' ? undefined : item.entry.status,
          ].filter(Boolean).join(' · '),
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
    const { entry, folder } = node;
    const item = new vscode.TreeItem(node.label);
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
