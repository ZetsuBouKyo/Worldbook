import { relative } from 'node:path';
import * as vscode from 'vscode';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { findRelatedEntries } from '../core/related-entries';
import type { RelatedEntry, RelationKind } from '../core/related-entries';
import { getEntryLabel, getTypeLabel } from './entry-label';
import type { LiveProjects } from './live-projects';
import { findProject } from './reference-providers';

interface Group {
  kind: RelationKind;
  items: Related[];
}

interface Related extends RelatedEntry {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
}

export type RelatedNode = Group | Related;

/** Lists the declared relations of the entry in the active editor. */
export class RelatedView implements vscode.TreeDataProvider<RelatedNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private document = vscode.window.activeTextEditor?.document;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    const view = vscode.window.createTreeView('worldbook.related', { treeDataProvider: this });
    context.subscriptions.push(
      this.changed,
      view,
      projects.onDidUpdate(() => this.changed.fire()),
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
    const { document } = this;
    if (!document || document.uri.scheme !== 'file') {
      return [];
    }
    const project = await findProject(this.projects, document);
    const path = project &&
      relative(project.folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
    const entry = project?.index.entries.find((item: IndexedEntry) => item.path === path);
    if (!project || !entry) {
      return [];
    }
    const items = findRelatedEntries(project.index, entry).map((item) => ({ ...item, ...project }));
    return (['reference', 'link', 'backlink'] as const)
      .map((kind) => ({ kind, items: items.filter((item) => item.kind === kind) }))
      .filter((group) => group.items.length);
  }

  getTreeItem(node: RelatedNode): vscode.TreeItem {
    const { l10n } = vscode;
    if ('items' in node) {
      const label = {
        reference: l10n.t('References'),
        link: l10n.t('Links in the text'),
        backlink: l10n.t('Referenced by'),
      }[node.kind];
      return new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
    }
    const { entry, field, folder, index } = node;
    const item = new vscode.TreeItem(getEntryLabel(entry));
    item.description = [getTypeLabel(entry, index), field].filter(Boolean).join(' · ');
    item.tooltip = entry.path;
    item.command = {
      command: 'vscode.open',
      title: l10n.t('Open source'),
      arguments: [vscode.Uri.joinPath(folder.uri, entry.path)],
    };
    return item;
  }
}
