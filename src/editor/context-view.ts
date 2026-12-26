import { relative } from 'node:path';
import * as vscode from 'vscode';
import { allowEntries, pinAllowed } from '../context/allowance';
import type { Allowance } from '../context/allowance';
import { buildContext } from '../context/build-context';
import type { ContextBelief, ContextItem, ContextResult, OmittedEntry } from '../context/build-context';
import { renderContext } from '../context/render-context';
import { getParagraphAt } from '../context/scan';
import type { ScanInput } from '../context/scan';
import { createTask, findMode, getSettings } from '../context/task';
import type { ContextTask } from '../context/task';
import { readFrontMatter } from '../core/entry';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { hashEntry } from '../core/summary-hash';
import {
  describeBlocker, describeCause, describeNotice, describeReason, describeTime, describeWay,
  getModeLabel, getSectionLabel, getSideLabel,
} from './context-labels';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { listPositionTypes } from '../narrative/story-position';
import type { LiveProjects } from './live-projects';
import { readReplyFormat } from './project-files';

const SCAN_DELAY_MS = 300;
const PREVIEW_SCHEME = 'worldbook-context';

interface SettingNode {
  kind: 'setting';
  label: string;
  value: string;
  command: string;
}

interface GroupNode {
  kind: 'group';
  label: string;
  children: ContextNode[];
}

interface MessageNode {
  kind: 'message';
  label: string;
  isError: boolean;
}

export interface EntryNode {
  kind: 'entry';
  folder: vscode.WorkspaceFolder;
  item: ContextItem | ContextBelief | OmittedEntry;
  isPinned: boolean;
  isAllowed: boolean;
}

export type ContextNode = SettingNode | GroupNode | MessageNode | EntryNode;

export interface ContextSnapshot {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
  task: ContextTask;
  result: ContextResult;
  /** Forbidden entries that the author allows for the next handoff. */
  allowed: IndexedEntry[];
  /** What the author asks replies to look like, without their own notes. */
  replyFormat: string;
}

/** The project of a file that the background can follow. */
function findFolder(document: vscode.TextDocument): vscode.WorkspaceFolder | undefined {
  return document.languageId === 'markdown'
    ? vscode.workspace.getWorkspaceFolder(document.uri)
    : undefined;
}

/** Shows what would be handed over for the current task, and why. */
export class ContextView
implements vscode.TreeDataProvider<ContextNode>, vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly previewChanged = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly onDidChange = this.previewChanged.event;
  private readonly scans = new Map<string, ScanInput>();
  private readonly tasks = new Map<string, ContextTask>();
  // Kept in memory only, so that no permission outlives the window.
  private readonly allowedIds = new Map<string, ReadonlySet<string>>();
  private readonly allowances = new Map<string, {
    source: ProjectIndex; ids: ReadonlySet<string>; allowance: Allowance;
  }>();
  private readonly handedOver = new Map<string, Readonly<Record<string, string>>>();
  private folder?: vscode.WorkspaceFolder;
  private isFrozen = false;
  private timer?: NodeJS.Timeout;
  private pending?: vscode.TextEditor;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly projects: LiveProjects,
  ) {
    const { window, workspace } = vscode;
    this.readEditor(window.activeTextEditor);
    context.subscriptions.push(
      this.changed,
      this.previewChanged,
      window.createTreeView('worldbook.context', { treeDataProvider: this }),
      workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, this),
      projects.onDidUpdate(() => this.refresh()),
      window.onDidChangeActiveTextEditor((editor) => this.scheduleScan(editor)),
      window.onDidChangeTextEditorSelection(({ textEditor }) => {
        // Edits can also move the cursor of a file in the back.
        if (textEditor === window.activeTextEditor) {
          this.scheduleScan(textEditor);
        }
      }),
      { dispose: () => clearTimeout(this.timer) },
    );
  }

  /** Stops or resumes following the cursor. */
  toggleFrozen(): void {
    this.settle();
    this.isFrozen = !this.isFrozen;
    if (!this.isFrozen) {
      this.readEditor(vscode.window.activeTextEditor);
    }
    this.refresh();
  }

  /** Reads a file that still waits for the delay, so that nothing uses the one before it. */
  settle(): void {
    clearTimeout(this.timer);
    const editor = this.pending;
    this.pending = undefined;
    if (editor && this.readEditor(editor)) {
      this.refresh();
    }
  }

  getTask(folder: vscode.WorkspaceFolder): ContextTask {
    const key = this.keyOf(folder);
    const task = this.tasks.get(key) ??
      { ...createTask(), ...this.context.workspaceState.get<Partial<ContextTask>>(key) };
    this.tasks.set(key, task);
    return task;
  }

  /** Remembers the task in the editor's own storage. It never changes project files. */
  async setTask(folder: vscode.WorkspaceFolder, task: ContextTask): Promise<void> {
    this.tasks.set(this.keyOf(folder), task);
    await this.context.workspaceState.update(this.keyOf(folder), task);
    this.refresh();
  }

  async getSnapshot(folder = this.folder): Promise<ContextSnapshot | undefined> {
    const source = folder && await this.projects.current(folder).catch(() => undefined);
    if (!folder || !source) {
      return undefined;
    }
    const { index, allowed } = this.lift(folder, source);
    const task = this.getTask(folder);
    const scan = this.scans.get(this.keyOf(folder)) ?? { text: '' };
    const replyFormat = await readReplyFormat(folder.uri.fsPath).catch(() => '');
    const result = buildContext(index, pinAllowed(task, allowed), scan, replyFormat);
    return { folder, index, task, result, allowed, replyFormat };
  }

  /** Allows a forbidden entry until the next handoff, or takes that back. */
  setAllowed(folder: vscode.WorkspaceFolder, id: string, isAllowed: boolean): void {
    const key = this.keyOf(folder);
    const ids = new Set(this.allowedIds.get(key));
    if (isAllowed) {
      ids.add(id);
    } else {
      ids.delete(id);
    }
    this.allowedIds.set(key, ids);
    this.refresh();
  }

  /** Ends every permission, and remembers what it was used for until the next handoff. */
  finishHandoff({ folder, allowed, result }: ContextSnapshot): void {
    const key = this.keyOf(folder);
    this.handedOver.set(key, Object.fromEntries(result.items
      .filter(({ entry }) => allowed.includes(entry))
      .map(({ entry }) => [entry.id, hashEntry(entry)])));
    this.allowedIds.delete(key);
    this.allowances.delete(key);
    if (allowed.length) {
      this.refresh();
    }
  }

  /** Allowed entries of the last handoff with their fingerprints. The list no longer has them. */
  getHandedOver(folder: vscode.WorkspaceFolder): Readonly<Record<string, string>> {
    return this.handedOver.get(this.keyOf(folder)) ?? {};
  }

  getPreviewUri(folder: vscode.WorkspaceFolder): vscode.Uri {
    return vscode.Uri.from({
      scheme: PREVIEW_SCHEME, path: '/' + folder.name + '.md', query: folder.uri.toString(),
    });
  }

  async showPreview(folder: vscode.WorkspaceFolder): Promise<void> {
    const document = await vscode.workspace.openTextDocument(this.getPreviewUri(folder));
    await vscode.window.showTextDocument(
      document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const folder = vscode.workspace.workspaceFolders
      ?.find((item) => item.uri.toString() === uri.query);
    const snapshot = folder && await this.getSnapshot(folder);
    return snapshot
      ? renderContext(
          snapshot.result, snapshot.task, snapshot.index.config.language, snapshot.replyFormat)
      : '';
  }

  async getChildren(node?: ContextNode): Promise<ContextNode[]> {
    if (node) {
      return node.kind === 'group' ? node.children : [];
    }
    const snapshot = await this.getSnapshot();
    return snapshot ? this.listNodes(snapshot) : [];
  }

  getTreeItem(node: ContextNode): vscode.TreeItem {
    const { ThemeIcon, TreeItem, TreeItemCollapsibleState } = vscode;
    if (node.kind === 'entry') {
      return this.getEntryItem(node);
    }
    if (node.kind === 'group') {
      // No icon: VS Code indents every leaf next to it as soon as one group has its own.
      return new TreeItem(node.label, TreeItemCollapsibleState.Expanded);
    }
    const item = new TreeItem(node.label);
    if (node.kind === 'message') {
      item.tooltip = node.label;
      item.iconPath = new ThemeIcon(node.isError ? 'error' : 'info');
    } else {
      item.description = node.value;
      item.tooltip = node.value;
      item.iconPath = new ThemeIcon('gear');
      item.command = { command: node.command, title: node.label };
    }
    return item;
  }

  private getEntryItem(
    { folder, item: selected, isPinned, isAllowed }: EntryNode,
  ): vscode.TreeItem {
    const { l10n, ThemeIcon } = vscode;
    const { entry, reasons, priority, via } = selected;
    const isOmitted = 'cause' in selected;
    const notices = isOmitted ? [] : selected.notices;
    const when = 'when' in selected ? selected.when : undefined;
    const told = 'belief' in selected ? selected.belief
      : 'recall' in selected ? selected.recall : undefined;
    const outcome = isOmitted
      ? describeCause(selected.cause)
      : [
          l10n.t('about {0} tokens', selected.tokens),
          ...(when?.isEnded || when?.time === 'future' || when?.time === 'undecided'
            ? [describeTime(when)]
            : []),
          ...('detail' in selected && selected.detail === 'summary' ? [l10n.t('Summary')] : []),
          // Among the pins, no heading says so.
          ...(isPinned && 'belief' in selected
            ? [l10n.t('Only what the character believes, without the entry')]
            : []),
        ].join(' · ');
    const item = new vscode.TreeItem(getEntryLabel(entry));
    item.description = ['P' + priority, outcome, isAllowed ? l10n.t('Allowed for one handoff')
      : via.length ? describeWay(selected) : describeReason(reasons[0]!)].join(' · ');
    item.tooltip = [
      entry.path, ...('relation' in selected && selected.relation ? [selected.relation] : []),
      ...('attitudes' in selected ? selected.attitudes ?? [] : []),
      ...(told ? [told.replace(/^- /, '')] : []), ...(via.length ? [describeWay(selected)] : []),
      ...new Set(reasons.map(describeReason)),
      ...(when ? [describeTime(when)] : []), ...notices.map(describeNotice),
    ].join('\n');
    // Most records have no event, so a warning for each of them would hide the others.
    const needsCare = notices.some((notice) =>
      notice !== 'confirm-external' && notice !== 'learning-unrecorded');
    item.iconPath = new ThemeIcon(isOmitted ? 'circle-slash'
      : needsCare || isAllowed ? 'warning' : 'belief' in selected ? 'comment' : 'check');
    item.contextValue = isAllowed ? 'allowed'
      : (isOmitted ? 'omitted' : 'included') + (isPinned ? 'Pinned' : '') +
        (entry.externalUse === 'forbidden' ? 'Forbidden' : '');
    item.command = {
      command: 'vscode.open',
      title: l10n.t('Open source'),
      arguments: [vscode.Uri.joinPath(folder.uri, entry.path)],
    };
    return item;
  }

  private listNodes(
    { folder, index, task, result, allowed, replyFormat }: ContextSnapshot,
  ): ContextNode[] {
    const { l10n } = vscode;
    const settings = getSettings(task, index.config);
    const none = l10n.t('Not set');
    const nameOf = (id?: string) => {
      const entry = id === undefined ? undefined : index.entriesById.get(id)?.[0];
      return entry
        ? [getEntryLabel(entry), getTypeLabel(entry, index)].filter(Boolean).join(' · ')
        : id ?? none;
    };
    const setting = (label: string, value: string, command: string): SettingNode =>
      ({ kind: 'setting', label, value, command: 'worldbook.' + command });
    const message = (label: string, isError = false): MessageNode =>
      ({ kind: 'message', label, isError });
    const isAllowed = ({ entry }: EntryNode['item']) => allowed.includes(entry);
    const isPinned = (item: EntryNode['item']) =>
      task.pinned.includes(item.entry.id) && !isAllowed(item);
    const group = (label: string, items: EntryNode['item'][]): ContextNode[] => {
      const children = items.map((item): EntryNode => ({
        kind: 'entry', folder, item, isPinned: isPinned(item), isAllowed: isAllowed(item),
      }));
      return children.length ? [{ kind: 'group', label, children }] : [];
    };
    const rest = <T extends EntryNode['item']>(items: T[]) =>
      items.filter((item) => !isPinned(item) && !isAllowed(item));
    const all = [...result.items, ...result.beliefs, ...result.omitted];
    const { background, available } = result.tokens;
    const images = result.imagesOfUnknownCost;
    return [
      ...result.blockers.map((blocker) => message(describeBlocker(blocker), true)),
      message(l10n.t('Estimated background: {0} of {1} tokens', background, available)),
      ...(images
        ? [message(l10n.t('Cost of {0} images is unknown and not included', images))]
        : []),
      ...(findMode(task.mode, index.config).isMissing
        ? [message(l10n.t('The mode "{0}" is not in the project configuration. Using {1}.',
          task.mode, getModeLabel(task.mode, index.config)), true)]
        : []),
      setting(l10n.t('Mode'), getModeLabel(task.mode, index.config), 'contextMode'),
      setting(l10n.t('Story position'), [
        nameOf(task.position),
        ...(this.hasSide(index, task) ? [getSideLabel(task.positionSide)] : []),
      ].join(' · '), 'contextPosition'),
      setting(l10n.t('Viewpoint'),
        task.viewpoint === undefined ? l10n.t('Author') : nameOf(task.viewpoint),
        'contextViewpoint'),
      ...(result.modeInstruction
        ? [setting(l10n.t('Instructions of the mode'), result.modeInstruction, 'contextMode')]
        : []),
      setting(l10n.t('Instructions'), task.instruction || none, 'contextInstruction'),
      setting(l10n.t('Creative limits'),
        Object.values(task.limits ?? {}).filter(Boolean).join(' / ') || none, 'contextLimits'),
      setting(l10n.t('Reply format'), replyFormat ? l10n.t('Included') : l10n.t('Not included'),
        'openReplyFormat'),
      setting(l10n.t('Range and budget'), [
        l10n.t('{0} layers, {1} entries, {2} tokens',
          settings.depth, settings.candidateLimit, settings.backgroundLimit),
        ...(settings.matchText ? [] : [l10n.t('Paragraph not used')]),
      ].join(' · '), 'contextSettings'),
      setting(l10n.t('Output order'), task.sectionOrder.map(getSectionLabel).join(' → '),
        'contextOrder'),
      setting(l10n.t('Follow the cursor'), this.isFrozen ? l10n.t('Paused') : l10n.t('On'),
        'contextFreeze'),
      ...group(l10n.t('Allowed for one handoff'), all.filter(isAllowed)),
      // One place for every pin, also for those that cannot be included, so that each can be undone.
      ...group(l10n.t('Pinned by you'), all.filter(isPinned)),
      ...group(l10n.t('Included, in output order'), rest(result.items)),
      ...group(l10n.t('Only what the character believes, without the entry'), rest(result.beliefs)),
      ...group(l10n.t('Left out, only shown here'), rest(result.omitted)),
    ];
  }

  private hasSide(index: ProjectIndex, { position }: ContextTask): boolean {
    const entry = position === undefined ? undefined : index.entriesById.get(position)?.[0];
    return entry !== undefined && listPositionTypes(index).includes(entry.type ?? '');
  }

  // Other modules cache their results for each index, so the same input must give the same one.
  private lift(folder: vscode.WorkspaceFolder, source: ProjectIndex): Allowance {
    const key = this.keyOf(folder);
    const ids = this.allowedIds.get(key);
    if (!ids?.size) {
      return { index: source, allowed: [] };
    }
    const known = this.allowances.get(key);
    if (known?.source === source && known.ids === ids) {
      return known.allowance;
    }
    const allowance = allowEntries(source, ids);
    this.allowances.set(key, { source, ids, allowance });
    return allowance;
  }

  private keyOf(folder: vscode.WorkspaceFolder): string {
    return 'context:' + folder.uri.toString();
  }

  private refresh(): void {
    this.changed.fire();
    vscode.workspace.textDocuments
      .filter(({ uri }) => uri.scheme === PREVIEW_SCHEME)
      .forEach(({ uri }) => this.previewChanged.fire(uri));
  }

  // Panels and previews have no folder, so the last text stays in use while they are open. They
  // also must not cancel the scan of the file before them.
  private scheduleScan(editor?: vscode.TextEditor): void {
    if (!this.isFrozen && editor && findFolder(editor.document)) {
      clearTimeout(this.timer);
      this.pending = editor;
      this.timer = setTimeout(() => this.settle(), SCAN_DELAY_MS);
    }
  }

  private readEditor(editor?: vscode.TextEditor): boolean {
    const document = editor?.document;
    const folder = document && findFolder(document);
    if (!editor || !document || !folder) {
      return false;
    }
    const markdown = document.getText();
    const body = readFrontMatter(markdown)?.body ?? markdown;
    const offset = document.offsetAt(editor.selection.active) - (markdown.length - body.length);
    const text = document.getText(editor.selection) ||
      (offset < 0 ? '' : getParagraphAt(body, offset));
    const currentPath = relative(folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
    const key = this.keyOf(folder);
    const previous = this.scans.get(key);
    const isSame = this.folder === folder && previous?.text === text &&
      previous.currentPath === currentPath;
    this.folder = folder;
    this.scans.set(key, { text, currentPath });
    return !isSame;
  }
}
