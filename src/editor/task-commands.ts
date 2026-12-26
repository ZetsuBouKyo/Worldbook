import * as vscode from 'vscode';
import { getModeLabel } from './context-labels';
import type { ContextSnapshot, ContextView, OrphanNode, TaskSlot } from './context-view';
import type { StoredTask } from './task-files';

type FileSnapshot = ContextSnapshot & { slot: TaskSlot };

async function askName(
  { tasks }: ContextSnapshot, value: string, current?: StoredTask,
): Promise<string | undefined> {
  const { l10n, window } = vscode;
  const name = await window.showInputBox({
    prompt: l10n.t('Name of the writing task'),
    value,
    ignoreFocusOut: true,
    validateInput: (input) => !input.trim()
      ? l10n.t('Enter a name.')
      : tasks.some((task) => task.file !== current?.file && task.name === input.trim())
        ? l10n.t('This file already has a task with this name.')
        : undefined,
  });
  return name?.trim() || undefined;
}

async function confirmRemoval({ name }: StoredTask): Promise<boolean> {
  const { l10n, window } = vscode;
  const remove = l10n.t('Delete');
  return await window.showWarningMessage(l10n.t('Delete the writing task "{0}"?', name), {
    modal: true, detail: l10n.t('The file moves to the recycle bin. Entries are not affected.'),
  }, remove) === remove;
}

/** Commands for the tasks of the present file. Arguments only name an orphaned task. */
export function registerTaskCommands(
  context: vscode.ExtensionContext, view: ContextView,
): void {
  const { commands, l10n, QuickPickItemKind, window } = vscode;

  async function getSnapshot(): Promise<FileSnapshot | undefined> {
    view.settle();
    const snapshot = await view.getSnapshot();
    if (!snapshot?.slot) {
      void window.showWarningMessage(
        l10n.t('Open a Markdown file of a Worldbook project first.'));
      return undefined;
    }
    return { ...snapshot, slot: snapshot.slot };
  }

  async function create(snapshot: FileSnapshot): Promise<boolean> {
    const { folder, slot } = snapshot;
    const name = await askName(snapshot, view.suggestName(folder, slot.file));
    return name !== undefined && view.addTask(folder, slot, name);
  }

  /** Runs with the task in use, or explains that there is none. */
  async function withTask(
    snapshot: FileSnapshot, run: (stored: StoredTask) => Promise<boolean>,
  ): Promise<boolean> {
    if (!snapshot.slot.stored) {
      void window.showInformationMessage(l10n.t('This file has no writing task yet.'));
      return false;
    }
    return run(snapshot.slot.stored);
  }

  const copy = (snapshot: FileSnapshot) => withTask(snapshot, async (stored) => {
    const name = await askName(snapshot, l10n.t('{0} copy', stored.name));
    return name !== undefined &&
      view.addTask(snapshot.folder, snapshot.slot, name, structuredClone(stored.task));
  });
  const rename = (snapshot: FileSnapshot) => withTask(snapshot, async (stored) => {
    const name = await askName(snapshot, stored.name, stored);
    return name !== undefined && view.renameTask(snapshot.folder, stored, name);
  });
  const remove = (snapshot: FileSnapshot) => withTask(snapshot, async (stored) =>
    await confirmRemoval(stored) && view.removeTask(snapshot.folder, stored));

  async function choose(snapshot: FileSnapshot): Promise<boolean> {
    const { folder, index, slot, tasks } = snapshot;
    const actions = [
      { label: '$(add) ' + l10n.t('Create a task'), run: create },
      ...(slot.stored ? [
        { label: '$(copy) ' + l10n.t('Duplicate this task'), run: copy },
        { label: '$(edit) ' + l10n.t('Rename this task'), run: rename },
        { label: '$(trash) ' + l10n.t('Delete this task'), run: remove },
      ] : []),
    ];
    const choice = await window.showQuickPick([
      ...tasks.map((stored) => ({
        label: stored.name,
        description: [
          getModeLabel(stored.task.mode, index.config),
          ...(stored.file === slot.stored?.file ? [l10n.t('In use')] : []),
        ].join(' · '),
        detail: stored.task.instruction || undefined,
        run: async () => {
          await view.chooseTask(folder, slot, stored);
          return true;
        },
      })),
      ...(tasks.length ? [{ label: '', kind: QuickPickItemKind.Separator, run: undefined }] : []),
      ...actions,
    ], { title: l10n.t('Writing tasks of this file') });
    return choice?.run?.(snapshot) ?? false;
  }

  const register = (name: string, run: (snapshot: FileSnapshot) => Promise<boolean>) =>
    commands.registerCommand('worldbook.' + name, async () => {
      const snapshot = await getSnapshot();
      return snapshot ? run(snapshot) : false;
    });
  context.subscriptions.push(
    register('taskSwitch', choose),
    register('taskCreate', create),
    register('taskCopy', copy),
    register('taskRename', rename),
    commands.registerCommand('worldbook.taskDelete', async (node?: Partial<OrphanNode>) => {
      if (node?.kind === 'orphan' && node.folder && node.task) {
        return await confirmRemoval(node.task) && view.removeTask(node.folder, node.task);
      }
      const snapshot = await getSnapshot();
      return snapshot ? remove(snapshot) : false;
    }),
    commands.registerCommand('worldbook.taskAttach', async (node?: Partial<OrphanNode>) => {
      const snapshot = node?.kind === 'orphan' ? await getSnapshot() : undefined;
      return snapshot && node?.task
        ? view.attachTask(snapshot.folder, node.task, snapshot.slot) : false;
    }),
  );
}
