import * as vscode from 'vscode';
import { readFrontMatter } from '../core/entry';
import type { Decision, ItemKind, ProposalItem, ProposalStatus } from '../core/proposal';
import type { ProjectIndex } from '../core/project-index';
import { getEntryLabel } from './entry-label';
import type { LiveProjects } from './live-projects';
import { findActiveFolder } from './project-commands';
import { listProposals } from './proposal-files';
import type { ProposalFile } from './proposal-files';

export interface ProposalFileNode {
  kind: 'file';
  file: ProposalFile;
}

export interface ProposalItemNode {
  kind: 'item';
  file: ProposalFile;
  item: ProposalItem;
  position: number;
  index?: ProjectIndex;
}

/** Saves another reply. The link of the empty list disappears with the first proposal. */
export interface ProposalSaveNode {
  kind: 'save';
}

export type ProposalNode = ProposalFileNode | ProposalItemNode | ProposalSaveNode;

const EXCERPT_LENGTH = 40;

export function getKindLabel(kind: ItemKind): string {
  const { l10n } = vscode;
  return {
    new: l10n.t('New entry'), change: l10n.t('Change to an existing entry'),
    assumption: l10n.t('Open assumption'), impact: l10n.t('Effect on other stories'),
  }[kind];
}

export function getDecisionLabel(decision: Decision | undefined): string {
  const { l10n } = vscode;
  return decision ? {
    adopted: l10n.t('Adopted'), adapted: l10n.t('Adopted with changes'),
    idea: l10n.t('Kept as an idea'), rejected: l10n.t('Rejected'),
  }[decision] : l10n.t('Not decided');
}

export function getProposalStatusLabel(status: ProposalStatus): string {
  const { l10n } = vscode;
  return {
    pending: l10n.t('To review'), reviewed: l10n.t('Reviewed'), rejected: l10n.t('Rejected'),
  }[status];
}

/** Shows the replies that wait for a review, and what the author decided so far. */
export class ProposalView implements vscode.TreeDataProvider<ProposalNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private folder = findActiveFolder();

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(
      this.changed,
      vscode.window.createTreeView('worldbook.proposals', { treeDataProvider: this }),
      // Changes of any Markdown file arrive here, also of those that are not indexed.
      projects.onDidUpdate(() => this.changed.fire()),
      vscode.window.onDidChangeActiveTextEditor(() => {
        const folder = findActiveFolder();
        if (folder && folder !== this.folder) {
          this.folder = folder;
          this.changed.fire();
        }
      }),
    );
  }

  refresh(): void {
    this.changed.fire();
  }

  async getChildren(node?: ProposalNode): Promise<ProposalNode[]> {
    const { workspaceFolders = [] } = vscode.workspace;
    const folder = this.folder ?? (workspaceFolders.length === 1 ? workspaceFolders[0] : undefined);
    if (!node) {
      const files = folder?.uri.scheme === 'file'
        ? await listProposals(folder).catch(() => [])
        : [];
      // An empty list has to stay empty, or VS Code hides its explanation.
      return files.length
        ? [...files.map((file): ProposalFileNode => ({ kind: 'file', file })), { kind: 'save' }]
        : [];
    }
    if (node.kind !== 'file') {
      return [];
    }
    const { file } = node;
    const index = await this.projects.current(file.folder).catch(() => undefined);
    return (file.proposal?.items ?? []).map((item, position): ProposalItemNode =>
      ({ kind: 'item', file, item, position, index }));
  }

  getTreeItem(node: ProposalNode): vscode.TreeItem {
    const { l10n, ThemeIcon, TreeItem, TreeItemCollapsibleState: State } = vscode;
    if (node.kind === 'save') {
      const item = new TreeItem(l10n.t('Save Clipboard as Proposal'));
      item.iconPath = new ThemeIcon('add');
      item.command = { command: 'worldbook.saveProposal', title: String(item.label) };
      return item;
    }
    const { file } = node;
    if (node.kind === 'file') {
      const { proposal } = file;
      const items = proposal?.items ?? [];
      const open = items.filter(({ decision }) => !decision).length;
      const isPending = proposal?.status === 'pending';
      const item = new TreeItem(file.name.replace(/\.md$/i, ''),
        !items.length ? State.None : isPending ? State.Expanded : State.Collapsed);
      item.description = !proposal
        ? l10n.t('The front matter is damaged')
        : [
            getProposalStatusLabel(proposal.status),
            items.length ? l10n.t('{0} of {1} not decided', open, items.length) : '',
          ].filter(Boolean).join(' · ');
      item.iconPath = new ThemeIcon(!proposal ? 'error' : isPending ? 'comment' : 'pass');
      item.contextValue = 'proposal';
      item.command = {
        command: 'vscode.open', title: l10n.t('Open source'), arguments: [file.uri],
      };
      return item;
    }
    const { item: { kind, name, text, target, decision }, index } = node;
    const entry = target === undefined ? undefined : index?.entriesById.get(target)?.[0];
    const words = [...text.replace(/\s+/g, ' ').trim()];
    const excerpt = words.slice(0, EXCERPT_LENGTH).join('') +
      (words.length > EXCERPT_LENGTH ? '…' : '');
    const item = new TreeItem(name ?? (entry ? getEntryLabel(entry) : target) ?? excerpt);
    item.description = [getKindLabel(kind), getDecisionLabel(decision)].join(' · ');
    item.tooltip = text;
    item.iconPath = new ThemeIcon(!decision
      ? 'circle-outline'
      : { adopted: 'check', adapted: 'edit', idea: 'lightbulb', rejected: 'close' }[decision]);
    item.contextValue = 'proposalItem';
    item.command = {
      command: 'vscode.open', title: l10n.t('Open source'),
      arguments: [file.uri, { selection: findPassage(file.text, text) }],
    };
    return item;
  }
}

/** Finds a marked passage in the reply. The author may have edited the file since. */
function findPassage(markdown: string, passage: string): vscode.Range | undefined {
  const source = markdown.replace(/\r\n/g, '\n');
  const header = readFrontMatter(source);
  const start = source.indexOf(passage, header ? source.length - header.body.length : 0);
  if (start === -1) {
    return undefined;
  }
  const positionAt = (offset: number) => {
    const lines = source.slice(0, offset).split('\n');
    return new vscode.Position(lines.length - 1, lines.at(-1)!.length);
  };
  return new vscode.Range(positionAt(start), positionAt(start + passage.length));
}
