import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { findTextMentions } from '../core/text-mentions';
import type { TextMention } from '../core/text-mentions';
import { expandImpact, findImpact, findUnlinkedMentions } from '../narrative/impact';
import type { Dependence, ImpactItem } from '../narrative/impact';
import type { PathLink } from '../narrative/type-change';
import { findInformed } from '../narrative/knowledge';
import type { Knowledge } from '../narrative/knowledge';
import type { ProjectEntry } from './active-entry';
import { getEntryLabel, getTypeLabel } from './entry-label';
import type { LiveProjects } from './live-projects';

const DEFAULT_DEPTH = 2;

interface GroupNode {
  kind: 'group';
  label: string;
  isCollapsed: boolean;
  children: ImpactNode[];
}

interface MessageNode {
  kind: 'message';
  label: string;
}

interface ItemNode {
  kind: 'item';
  project: ProjectEntry;
  item: ImpactItem;
  /** Paths that the list already shows. */
  seen: ReadonlySet<string>;
}

interface PlaceNode {
  kind: 'place';
  project: ProjectEntry;
  place: Dependence;
}

interface KnowledgeNode {
  kind: 'knowledge';
  project: ProjectEntry;
  character: IndexedEntry;
  knowledge: Knowledge;
}

interface MentionNode {
  kind: 'mention';
  project: ProjectEntry;
  mention: TextMention;
}

export type ImpactNode =
  | GroupNode | MessageNode | ItemNode | PlaceNode | KnowledgeNode | MentionNode;

interface Target {
  folder: vscode.WorkspaceFolder;
  path: string;
  id: string;
  /** Earlier name, after a rename. */
  oldName?: string;
  /** Links that a move of the file has broken. */
  brokenLinks?: readonly PathLink[];
}

function describePlace({ kind, field, scene }: Dependence): string {
  return kind === 'link'
    ? vscode.l10n.t('Link in the text')
    : [field, scene].filter(Boolean).join(' · ');
}

function describeKnowledge(
  { as, strength, since, source, isInvalid }: Knowledge, index: ProjectIndex,
): string {
  const { l10n } = vscode;
  const origin = source === 'participant' ? l10n.t('Took part') : l10n.t('Recorded');
  if (isInvalid) {
    return [origin, l10n.t('Not valid, counts as not knowing')].join(' · ');
  }
  const state = {
    knows: strength ? l10n.t('Knows') : l10n.t('Forgotten'), suspects: l10n.t('Suspects'),
    mistaken: l10n.t('Mistaken'), can_infer: l10n.t('Can infer'),
  }[as];
  const event = since && index.entriesById.get(since.id)?.[0];
  return [
    origin, state + ' ' + strength,
    ...(since ? [l10n.t('since {0}', event ? getEntryLabel(event) : since.id)] : []),
  ].join(' · ');
}

function describeMention({ place, field = '' }: TextMention): string {
  const { l10n } = vscode;
  return {
    heading: l10n.t('Heading'), link: l10n.t('Link text'), text: l10n.t('Text'),
    summary: l10n.t('Summary'), field,
  }[place];
}

/** Lists what may need a review when one entry changes. It never decides what is wrong. */
export class ImpactView implements vscode.TreeDataProvider<ImpactNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<ImpactNode>;
  private target?: Target;
  /** Chosen in the list. It does not change the setting. */
  private depth?: number;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    this.view = vscode.window.createTreeView('worldbook.impact', { treeDataProvider: this });
    context.subscriptions.push(
      this.changed,
      this.view,
      projects.onDidUpdate(() => this.changed.fire()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('worldbook.impact')) {
          this.changed.fire();
        }
      }),
    );
  }

  /** Keeps showing this entry while the author opens others from the list. */
  async show(
    { folder, entry }: ProjectEntry, oldName?: string, brokenLinks?: readonly PathLink[],
  ): Promise<void> {
    this.target = { folder, path: entry.path, id: entry.id, oldName, brokenLinks };
    this.changed.fire();
    await vscode.commands.executeCommand('worldbook.impact.focus');
  }

  /** Layers to follow, for this list only. Undefined returns to the setting. */
  setDepth(depth: number | undefined): void {
    this.depth = depth;
    this.changed.fire();
  }

  getDepth(): number {
    // 0 stands for every layer, because the settings page can only edit numbers directly.
    const depth = this.depth ?? vscode.workspace.getConfiguration('worldbook', this.target?.folder)
      .get<unknown>('impact.depth');
    return !Number.isInteger(depth) || Number(depth) < 0
      ? DEFAULT_DEPTH
      : Number(depth) || Infinity;
  }

  async getChildren(node?: ImpactNode): Promise<ImpactNode[]> {
    if (!node) {
      return this.listGroups();
    }
    if (node.kind === 'group') {
      return node.children;
    }
    if (node.kind !== 'item') {
      return [];
    }
    const { item, project, seen } = node;
    const more = item.more ? expandImpact(project.index, item, seen) : [];
    const listed = new Set([...seen, ...more.map(({ entry }) => entry.path)]);
    return [
      ...(item.places.length > 1
        ? item.places.map((place): PlaceNode => ({ kind: 'place', project, place }))
        : []),
      ...more.map((next): ItemNode => ({ kind: 'item', project, item: next, seen: listed })),
    ];
  }

  getTreeItem(node: ImpactNode): vscode.TreeItem {
    const { l10n, ThemeIcon, TreeItem, TreeItemCollapsibleState: State } = vscode;
    switch (node.kind) {
      case 'group':
        return new TreeItem(node.label, node.isCollapsed ? State.Collapsed : State.Expanded);
      case 'message': {
        const item = new TreeItem(node.label);
        item.iconPath = new ThemeIcon('info');
        return item;
      }
      case 'item': {
        const { entry, places, via, distance, more } = node.item;
        const item = this.getEntryItem(node.project, entry, places[0]);
        item.description = [
          item.description,
          distance > 1
            ? l10n.t('through {0}', getEntryLabel(via))
            : [...new Set(places.map(describePlace))].join(', '),
          more ? l10n.t('{0} more', more) : '',
        ].filter(Boolean).join(' · ');
        item.collapsibleState = more || places.length > 1 ? State.Collapsed : State.None;
        return item;
      }
      case 'place': {
        const { from, line } = node.place;
        const item = this.getEntryItem(node.project, from, node.place);
        item.label = describePlace(node.place);
        item.description = l10n.t('Line {0}', line);
        item.contextValue = undefined;
        return item;
      }
      case 'knowledge': {
        const { character, knowledge, project } = node;
        const item = this.getEntryItem(project, character);
        item.description = describeKnowledge(knowledge, project.index);
        item.tooltip = [character.path, item.description, knowledge.belief]
          .filter(Boolean).join('\n');
        return item;
      }
      case 'mention': {
        const { mention } = node;
        const item = this.getEntryItem(node.project, mention.entry, mention, mention.term.length);
        const label = getEntryLabel(mention.entry);
        item.label = mention.excerpt;
        item.tooltip = mention.excerpt + '\n' + mention.entry.path;
        item.description = [label, describeMention(mention)].join(' · ');
        return item;
      }
    }
  }

  private async listGroups(): Promise<ImpactNode[]> {
    const { l10n } = vscode;
    const { target } = this;
    const index = target && await this.projects.current(target.folder).catch(() => undefined);
    if (!target || !index) {
      return [];
    }
    // The entry may have been moved, or its ID may be shared, so the path comes first.
    const entry = index.entries.find(({ path }) => path === target.path) ??
      index.entriesById.get(target.id)?.[0];
    if (!entry) {
      return [{ kind: 'message', label: l10n.t('This entry no longer exists.') }];
    }
    // The name can change while the list stays open.
    this.view.description = getEntryLabel(entry);
    const project: ProjectEntry = { folder: target.folder, index, entry };
    const layers = findImpact(index, entry, this.getDepth());
    const seen = new Set([entry.path, ...layers.flat().map((item) => item.entry.path)]);
    const group = (label: string, children: ImpactNode[], isCollapsed = false): ImpactNode[] =>
      children.length
        ? [{ kind: 'group', label: label + ' (' + children.length + ')', children, isCollapsed }]
        : [];
    const mention = (item: TextMention): MentionNode => ({ kind: 'mention', project, mention: item });
    const groups = [
      ...group(l10n.t('Links by path to correct'), (target.brokenLinks ?? []).map((link) => mention({
        ...link, term: link.target, place: 'field', field: l10n.t('Line {0}', link.line),
      }))),
      ...(target.oldName === undefined ? [] : group(
        l10n.t('Still says "{0}"', target.oldName),
        this.findOldName(index, entry, target.oldName).map(mention))),
      ...layers.flatMap((items, position) => group(
        position ? l10n.t('Indirect, layer {0}', position + 1) : l10n.t('Direct references'),
        items.map((item): ItemNode => ({ kind: 'item', project, item, seen })),
        position > 1)),
      ...group(l10n.t('What characters know'), findInformed(index, entry)
        .map((item): KnowledgeNode => ({ kind: 'knowledge', project, ...item }))),
      ...group(l10n.t('Only named in the text'), findUnlinkedMentions(index, entry).map(mention)),
    ];
    return groups.length
      ? groups
      : [{ kind: 'message', label: l10n.t('No other entry refers to this one.') }];
  }

  private findOldName(index: ProjectIndex, renamed: IndexedEntry, oldName: string): TextMention[] {
    // An unnamed entry used its ID as a heading. Elsewhere the ID is still correct.
    return oldName === renamed.id
      ? findTextMentions([renamed], [oldName]).filter(({ place }) => place === 'heading')
      : findTextMentions(index.entries, [oldName], (entry) => entry === renamed
          ? [index.config.nameField, 'aliases', 'former_names']
          : []);
  }

  private getEntryItem(
    { folder, index }: ProjectEntry,
    entry: IndexedEntry,
    position: SourcePosition = entry.idPosition,
    length = 0,
  ): vscode.TreeItem {
    const item = new vscode.TreeItem(getEntryLabel(entry));
    item.description = getTypeLabel(entry, index);
    item.tooltip = entry.path;
    item.contextValue = 'entry';
    const start = new vscode.Position(position.line - 1, position.column - 1);
    item.command = {
      command: 'vscode.open',
      title: vscode.l10n.t('Open source'),
      arguments: [
        vscode.Uri.joinPath(folder.uri, entry.path),
        { selection: new vscode.Range(start, start.translate(0, length)) },
      ],
    };
    return item;
  }
}
