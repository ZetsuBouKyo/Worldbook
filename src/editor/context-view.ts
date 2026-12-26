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
import { isUntouched } from '../context/task-file';
import type { TaskOwner } from '../context/task-file';
import { readExistingId, readFrontMatter } from '../core/entry';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { hashEntry } from '../core/summary-hash';
import {
  describeBlocker, describeCause, describeNotice, describeReason, describeTime, describeWay,
  getModeLabel, getSectionLabel, getSideLabel,
} from './context-labels';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { isAhead, listPositionTypes } from '../narrative/story-position';
import type { LiveProjects } from './live-projects';
import { inspect, readReplyFormat } from './project-files';
import { isProposal } from './proposal-files';
import { createTaskFileName } from './task-files';
import type { DamagedTask, StoredTask } from './task-files';
import { TaskStore } from './task-store';

const SCAN_DELAY_MS = 300;
const PREVIEW_SCHEME = 'worldbook-context';

interface SettingNode {
  kind: 'setting';
  label: string;
  value: string;
  command: string;
  contextValue?: string;
  icon?: string;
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
  /** Opened when the author chooses the message. */
  uri?: vscode.Uri;
}

/** A task whose file is gone. */
export interface OrphanNode {
  kind: 'orphan';
  folder: vscode.WorkspaceFolder;
  task: StoredTask;
}

export interface EntryNode {
  kind: 'entry';
  folder: vscode.WorkspaceFolder;
  item: ContextItem | ContextBelief | OmittedEntry;
  isPinned: boolean;
  isAllowed: boolean;
}

export type ContextNode = SettingNode | GroupNode | MessageNode | EntryNode | OrphanNode;

/** The file that the background is for, with what the author reads or selects there. */
interface FollowedFile extends ScanInput {
  /** Relative to the project root. */
  currentPath: string;
  /** ID in the front matter, whether or not it belongs to an indexed entry. */
  id?: string;
}

/** Where a change of the task belongs, also when the author opens another file meanwhile. */
export interface TaskSlot {
  file: FollowedFile;
  /** Missing while the file has no task. */
  stored?: StoredTask;
}

export interface ContextSnapshot {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
  task: ContextTask;
  result: ContextResult;
  slot?: TaskSlot;
  /** All tasks of the file. */
  tasks: StoredTask[];
  /** Tasks whose file is gone. */
  orphans: StoredTask[];
  damaged: readonly DamagedTask[];
  /** Names the task for which entries were allowed. */
  allowanceKey: string;
  /** Forbidden entries that the author allows for the next handoff. */
  allowed: IndexedEntry[];
  /** What the author asks replies to look like, without their own notes. */
  replyFormat: string;
}

/** The project of a file that the background can follow. */
function findFolder(document: vscode.TextDocument): vscode.WorkspaceFolder | undefined {
  const folder = document.languageId === 'markdown'
    ? vscode.workspace.getWorkspaceFolder(document.uri)
    : undefined;
  // Replies and settings such as the reply format are opened while working on another file.
  return folder && !isProposal(folder, document.uri) &&
    !/^\.worldbook\//i.test(getPath(folder, document.uri)) ? folder : undefined;
}

function getPath(folder: vscode.WorkspaceFolder, uri: vscode.Uri): string {
  return relative(folder.uri.fsPath, uri.fsPath).replaceAll('\\', '/');
}

function isOwner(owner: TaskOwner, { id, currentPath }: FollowedFile): boolean {
  return 'entry' in owner ? owner.entry === id : owner.path === currentPath;
}

/** Earlier versions kept one task for the whole project here. */
export async function forgetProjectTasks(state: vscode.Memento): Promise<void> {
  for (const key of state.keys().filter((item) => item.startsWith('context:'))) {
    await state.update(key, undefined);
  }
}

/** Shows what would be handed over for the current task, and why. */
export class ContextView
implements vscode.TreeDataProvider<ContextNode>, vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly previewChanged = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly onDidChange = this.previewChanged.event;
  private readonly scans = new Map<string, FollowedFile>();
  private readonly store = new TaskStore();
  // Kept in memory only, so that no permission outlives the window.
  private readonly allowedIds = new Map<string, ReadonlySet<string>>();
  private readonly allowances = new Map<string, {
    source: ProjectIndex; ids: ReadonlySet<string>; allowance: Allowance;
  }>();
  private readonly handedOver = new Map<string, Readonly<Record<string, string>>>();
  private folder?: vscode.WorkspaceFolder;
  /** Whether the author keeps the present file while opening others. */
  private isFixed = false;
  /** A file opened from the list, which does not take over while it stays in front. */
  private visited?: string;
  /** The file in front, while the background stays with another one. */
  private passed?: vscode.TextDocument;
  private timer?: NodeJS.Timeout;
  private pending?: vscode.TextEditor;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly projects: LiveProjects,
  ) {
    const { window, workspace } = vscode;
    void forgetProjectTasks(context.workspaceState);
    this.readEditor(window.activeTextEditor);
    context.subscriptions.push(
      this.store,
      this.store.onDidChange(() => this.refresh()),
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

  /** Keeps the present file, or follows the one in the editor again. */
  toggleFixed(): void {
    this.settle();
    if (this.isFixed) {
      this.isFixed = false;
      this.followActive();
    } else {
      this.isFixed = this.folder !== undefined;
      this.refresh();
    }
  }

  /** Takes over the file in front, also when it was opened from the list. */
  followActive(): void {
    this.visited = undefined;
    this.passed = undefined;
    this.readEditor(vscode.window.activeTextEditor);
    this.refresh();
  }

  /** Opens an entry of the list, and stays with the present file. */
  async visit(uri: vscode.Uri): Promise<void> {
    this.settle();
    const { folder } = this;
    if (folder && this.scans.get(this.keyOf(folder))?.currentPath !== getPath(folder, uri)) {
      this.visited = uri.toString();
    }
    await vscode.commands.executeCommand('vscode.open', uri);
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

  /** The chosen task of the present file, or a new one that is not stored yet. */
  getTask(folder: vscode.WorkspaceFolder): ContextTask {
    return this.getSlot(folder)?.stored?.task ?? createTask();
  }

  getSlot(folder: vscode.WorkspaceFolder): TaskSlot | undefined {
    const file = this.scans.get(this.keyOf(folder));
    return file && { file, stored: this.findStored(folder, file) };
  }

  /** Changes a task in the project. A file without one gets it with the first change. */
  async setTask(
    folder: vscode.WorkspaceFolder, task: ContextTask, slot = this.getSlot(folder),
  ): Promise<boolean> {
    if (!slot) {
      return false;
    }
    const { file } = slot;
    if (slot.stored) {
      return this.store.update(folder, slot.stored.file, { task });
    }
    await this.store.ready(folder);
    const owner = await this.getOwner(folder, file);
    // An earlier change may have made the task just now.
    const stored = this.findStored(folder, file);
    if (stored) {
      return this.store.update(folder, stored.file, { task });
    }
    return isUntouched(task) || this.addStored(folder, file, owner, this.suggestName(folder, file), task);
  }

  /** Makes another task for the file, and chooses it. */
  async addTask(
    folder: vscode.WorkspaceFolder, { file }: TaskSlot, name: string, task = createTask(),
  ): Promise<boolean> {
    await this.store.ready(folder);
    return this.addStored(folder, file, await this.getOwner(folder, file), name, task);
  }

  async chooseTask(
    folder: vscode.WorkspaceFolder, { file }: TaskSlot, stored: StoredTask,
  ): Promise<void> {
    await this.setChoice(folder, file, stored.file);
    this.refresh();
  }

  renameTask(
    folder: vscode.WorkspaceFolder, { file }: StoredTask, name: string,
  ): Promise<boolean> {
    return this.store.update(folder, file, { name });
  }

  /** Moves a task to the recycle bin. The author has already confirmed it. */
  removeTask(
    folder: vscode.WorkspaceFolder, { file }: StoredTask, useTrash = true,
  ): Promise<boolean> {
    return this.store.remove(folder, file, useTrash);
  }

  /** Gives a task whose file is gone to the present file, and chooses it. */
  async attachTask(
    folder: vscode.WorkspaceFolder, stored: StoredTask, { file }: TaskSlot,
  ): Promise<boolean> {
    const owner = await this.getOwner(folder, file);
    await this.setChoice(folder, file, stored.file);
    return this.store.update(folder, stored.file, { owner });
  }

  /** A name that no task of the file has yet. */
  suggestName(folder: vscode.WorkspaceFolder, file: FollowedFile): string {
    const names = this.listTasks(folder, file).map(({ name }) => name);
    let number = 1;
    while (names.includes(vscode.l10n.t('Task {0}', number))) {
      number++;
    }
    return vscode.l10n.t('Task {0}', number);
  }

  async getSnapshot(folder = this.folder): Promise<ContextSnapshot | undefined> {
    const source = folder && await this.projects.current(folder).catch(() => undefined);
    if (!folder || !source) {
      return undefined;
    }
    await this.store.ready(folder);
    const replyFormat = await readReplyFormat(folder.uri.fsPath).catch(() => '');
    const orphans = await this.findOrphans(folder, source);
    const slot = this.getSlot(folder);
    const allowanceKey = this.getAllowanceKey(folder);
    const { index, allowed } = this.lift(allowanceKey, source);
    const task = slot?.stored?.task ?? createTask();
    const scan = slot?.file ?? { text: '' };
    const result = buildContext(index, pinAllowed(task, allowed), scan, replyFormat);
    return {
      folder, index, task, result, allowed, replyFormat, allowanceKey, orphans,
      ...(slot ? { slot } : {}), tasks: slot ? this.listTasks(folder, slot.file) : [],
      damaged: this.store.listDamaged(folder),
    };
  }

  /** Allows a forbidden entry until the next handoff, or takes that back. */
  setAllowed(
    folder: vscode.WorkspaceFolder, id: string, isAllowed: boolean,
    key = this.getAllowanceKey(folder),
  ): void {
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
  finishHandoff({ folder, allowed, allowanceKey: key, result }: ContextSnapshot): void {
    this.handedOver.set(this.keyOf(folder), Object.fromEntries(result.items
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
    if (node.kind === 'orphan') {
      const { owner, name, file } = node.task;
      const item = new TreeItem(name);
      item.description = 'entry' in owner ? owner.entry : owner.path;
      item.iconPath = new ThemeIcon('question');
      item.contextValue = 'orphanTask';
      item.command = {
        command: 'vscode.open', title: vscode.l10n.t('Open source'),
        arguments: [this.store.getUri(node.folder, file)],
      };
      return item;
    }
    const item = new TreeItem(node.label);
    if (node.kind === 'message') {
      item.tooltip = node.label;
      item.iconPath = new ThemeIcon(node.isError ? 'error' : 'info');
      if (node.uri) {
        item.command = {
          command: 'vscode.open', title: vscode.l10n.t('Open source'), arguments: [node.uri],
        };
      }
    } else {
      item.description = node.value;
      item.tooltip = node.value;
      item.iconPath = new ThemeIcon(node.icon ?? 'gear');
      item.contextValue = node.contextValue;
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
          ...(when && (when.isEnded || isAhead(when.time) || when.time === 'undecided')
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
      ...('inherited' in selected ? selected.inherited ?? [] : []),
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
      command: 'worldbook.visitContextEntry',
      title: l10n.t('Open source'),
      arguments: [vscode.Uri.joinPath(folder.uri, entry.path)],
    };
    return item;
  }

  private listNodes(
    {
      folder, index, task, result, allowed, replyFormat, slot, tasks, orphans, damaged,
    }: ContextSnapshot,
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
    const nameOfFile = (path: string) => {
      const entry = index.entries.find((item) => item.path === path);
      return entry ? getEntryLabel(entry) : path.split('/').at(-1)!;
    };
    const { stored } = slot ?? {};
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
      ...damaged.map(({ file, error }): MessageNode => ({
        ...message(!file
          ? l10n.t('The writing tasks of this project could not be read.')
          : !error
            ? l10n.t('The writing task {0} could not be read.', file)
            : error.field === undefined
              ? l10n.t('The writing task {0} has a mistake in line {1}.', file, error.line)
              : l10n.t('The writing task {0} has a value in line {1} that cannot be used: {2}',
                file, error.line, error.field), true),
        ...(file ? { uri: this.store.getUri(folder, file) } : {}),
      })),
      ...(slot ? [
        {
          ...setting(l10n.t('File'), nameOfFile(slot.file.currentPath) + ' · ' + (this.isFixed
            ? l10n.t('Kept while you open others')
            : l10n.t('Follows the editor')), 'contextFix'),
          icon: this.isFixed ? 'lock' : 'file',
        },
        ...(this.passed && findFolder(this.passed) ? [{
          ...setting(l10n.t('In the editor'), l10n.t('{0} · choose to work on this file',
            nameOfFile(getPath(findFolder(this.passed)!, this.passed.uri))), 'contextFollow'),
          icon: 'arrow-swap',
        }] : []),
        {
          ...setting(l10n.t('Writing task'), !stored
            ? l10n.t('None yet. Your first change makes one.')
            : stored.name + (tasks.length > 1
              ? ' · ' + l10n.t('{0} of {1}', tasks.findIndex(({ file }) => file === stored.file) + 1,
                tasks.length)
              : ''), 'taskSwitch'),
          contextValue: stored ? 'task' : 'noTask', icon: 'checklist',
        },
      ] : []),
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
      ...group(l10n.t('Allowed for one handoff'), all.filter(isAllowed)),
      // One place for every pin, also for those that cannot be included, so that each can be undone.
      ...group(l10n.t('Pinned by you'), all.filter(isPinned)),
      ...group(l10n.t('Included, in output order'), rest(result.items)),
      ...group(l10n.t('Only what the character believes, without the entry'), rest(result.beliefs)),
      ...group(l10n.t('Left out, only shown here'), rest(result.omitted)),
      ...(orphans.length ? [{
        kind: 'group' as const, label: l10n.t('Tasks whose file is gone'),
        children: orphans.map((item): OrphanNode => ({ kind: 'orphan', folder, task: item })),
      }] : []),
    ];
  }

  private hasSide(index: ProjectIndex, { position }: ContextTask): boolean {
    const entry = position === undefined ? undefined : index.entriesById.get(position)?.[0];
    return entry !== undefined && listPositionTypes(index).includes(entry.type ?? '');
  }

  // Other modules cache their results for each index, so the same input must give the same one.
  private lift(key: string, source: ProjectIndex): Allowance {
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
    return folder.uri.toString();
  }

  /** A permission belongs to one task, so that no other background includes the entry. */
  private getAllowanceKey(folder: vscode.WorkspaceFolder): string {
    const slot = this.getSlot(folder);
    return JSON.stringify([folder.uri.toString(), slot?.file.currentPath, slot?.stored?.file]);
  }

  private listTasks(folder: vscode.WorkspaceFolder, file: FollowedFile): StoredTask[] {
    return this.store.list(folder).filter(({ owner }) => isOwner(owner, file)).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }) || (a.file < b.file ? -1 : 1));
  }

  private findStored(
    folder: vscode.WorkspaceFolder, file: FollowedFile,
  ): StoredTask | undefined {
    const tasks = this.listTasks(folder, file);
    const choice = this.getChoices(folder)[file.id ?? file.currentPath];
    return tasks.find((task) => task.file === choice) ?? tasks[0];
  }

  /** Which task the author used last for each file. This is personal, so it stays out of the project. */
  private getChoices(folder: vscode.WorkspaceFolder): Readonly<Record<string, string>> {
    return this.context.workspaceState.get('writing-task:' + this.keyOf(folder)) ?? {};
  }

  private async setChoice(
    folder: vscode.WorkspaceFolder, file: FollowedFile, task: string,
  ): Promise<void> {
    await this.context.workspaceState.update('writing-task:' + this.keyOf(folder),
      { ...this.getChoices(folder), [file.id ?? file.currentPath]: task });
  }

  /** Only an indexed entry is found by its ID later. */
  private async getOwner(
    folder: vscode.WorkspaceFolder, { id, currentPath }: FollowedFile,
  ): Promise<TaskOwner> {
    const index = await this.projects.current(folder).catch(() => undefined);
    return id !== undefined &&
      index?.entriesById.get(id)?.some(({ path }) => path === currentPath)
      ? { entry: id } : { path: currentPath };
  }

  private async addStored(
    folder: vscode.WorkspaceFolder, file: FollowedFile, owner: TaskOwner, name: string,
    task: ContextTask,
  ): Promise<boolean> {
    const stored: StoredTask = { file: createTaskFileName(), name, owner, task };
    const isFirst = !this.listTasks(folder, file).length;
    const before = JSON.stringify([folder.uri.toString(), file.currentPath, undefined]);
    const after = JSON.stringify([folder.uri.toString(), file.currentPath, stored.file]);
    const permission = this.allowedIds.get(before);
    // The first task continues what the author did without one.
    if (isFirst && permission) {
      this.allowedIds.delete(before);
      this.allowedIds.set(after, permission);
    }
    const writing = this.store.add(folder, stored);
    await this.setChoice(folder, file, stored.file);
    this.refresh();
    return writing;
  }

  private async findOrphans(
    folder: vscode.WorkspaceFolder, index: ProjectIndex,
  ): Promise<StoredTask[]> {
    const file = this.scans.get(this.keyOf(folder));
    const states = await Promise.all(this.store.list(folder).map(async (task) => {
      const { owner } = task;
      const isKnown = file && isOwner(owner, file) || ('entry' in owner
        ? index.entriesById.has(owner.entry)
        : await inspect(vscode.Uri.joinPath(folder.uri, owner.path).fsPath, false)
          .catch(() => false));
      return isKnown ? [] : [task];
    }));
    return states.flat();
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
    const folder = editor && findFolder(editor.document);
    if (!editor || !folder) {
      return;
    }
    const { document } = editor;
    if (this.visited !== document.uri.toString()) {
      this.visited = undefined;
    }
    const isPresent = folder === this.folder &&
      this.scans.get(this.keyOf(folder))?.currentPath === getPath(folder, document.uri);
    const passed = !isPresent && (this.isFixed || this.visited) ? document : undefined;
    if (passed !== this.passed) {
      this.passed = passed;
      this.refresh();
    }
    if (!passed) {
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
    const currentPath = getPath(folder, document.uri);
    const id = readExistingId(markdown);
    const key = this.keyOf(folder);
    const previous = this.scans.get(key);
    const isSame = this.folder === folder && previous?.text === text &&
      previous.currentPath === currentPath && previous.id === id;
    this.folder = folder;
    this.scans.set(key, { text, currentPath, ...(id === undefined ? {} : { id }) });
    return !isSame;
  }
}
