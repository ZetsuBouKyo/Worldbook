import * as vscode from 'vscode';
import type { TaskFile } from '../context/task-file';
import { readTasks, TASK_DIRECTORY, TaskConflictError, writeTask } from './task-files';
import type { DamagedTask, StoredTask } from './task-files';

interface ProjectTasks {
  tasks: StoredTask[];
  damaged: DamagedTask[];
  /** Reading and writing happen one after the other, so that neither uses half of the other. */
  work: Promise<void>;
  /** Files with a change that is not written yet. */
  waiting: Set<string>;
  watchers: vscode.Disposable[];
}

/** Keeps the writing tasks of every project in memory, and in step with their files. */
export class TaskStore implements vscode.Disposable {
  private readonly projects = new Map<string, ProjectTasks>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  /** Waits until the files are read, and until earlier changes are written. */
  ready(folder: vscode.WorkspaceFolder): Promise<void> {
    return this.open(folder).work;
  }

  list(folder: vscode.WorkspaceFolder): readonly StoredTask[] {
    return this.open(folder).tasks;
  }

  listDamaged(folder: vscode.WorkspaceFolder): readonly DamagedTask[] {
    return this.open(folder).damaged;
  }

  getUri(folder: vscode.WorkspaceFolder, file: string): vscode.Uri {
    return vscode.Uri.joinPath(folder.uri, TASK_DIRECTORY, file);
  }

  /** Shows the new task at once. Resolves to whether it was also written. */
  add(folder: vscode.WorkspaceFolder, task: StoredTask): Promise<boolean> {
    this.open(folder).tasks.push(task);
    return this.write(folder, task.file);
  }

  /** Changes a task by its file, because it may have been read again in the meantime. */
  update(
    folder: vscode.WorkspaceFolder, file: string, change: Partial<TaskFile>,
  ): Promise<boolean> {
    const task = this.open(folder).tasks.find((item) => item.file === file);
    if (!task) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('This writing task no longer exists. Nothing was changed.'));
      return Promise.resolve(false);
    }
    Object.assign(task, change);
    return this.write(folder, file);
  }

  /** Moves the file of a task to the recycle bin. */
  async remove(
    folder: vscode.WorkspaceFolder, file: string, useTrash: boolean,
  ): Promise<boolean> {
    const project = this.open(folder);
    let isRemoved = false;
    await this.enqueue(project, async () => {
      const uri = this.getUri(folder, file);
      isRemoved = await vscode.workspace.fs.delete(uri, { useTrash })
        .then(() => true, () => false);
      if (isRemoved) {
        project.tasks = project.tasks.filter((task) => task.file !== file);
      } else {
        void vscode.window.showErrorMessage(vscode.l10n.t(
          '{0} could not be moved to the recycle bin.', vscode.workspace.asRelativePath(uri)));
      }
    });
    this.changed.fire();
    return isRemoved;
  }

  dispose(): void {
    this.changed.dispose();
    this.projects.forEach(({ watchers }) => watchers.forEach((item) => item.dispose()));
    this.projects.clear();
  }

  private open(folder: vscode.WorkspaceFolder): ProjectTasks {
    const key = folder.uri.toString();
    const known = this.projects.get(key);
    if (known) {
      return known;
    }
    const project: ProjectTasks = {
      tasks: [], damaged: [], work: Promise.resolve(), waiting: new Set(), watchers: [],
    };
    this.projects.set(key, project);
    const reload = () => void this.reload(folder, project);
    // The folder itself can come and go as one, without a word about its files.
    for (const pattern of [TASK_DIRECTORY, TASK_DIRECTORY + '/*.yaml']) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, pattern));
      project.watchers.push(watcher, watcher.onDidCreate(reload), watcher.onDidChange(reload),
        watcher.onDidDelete(reload));
    }
    reload();
    return project;
  }

  private enqueue(project: ProjectTasks, step: () => Promise<void>): Promise<void> {
    project.work = project.work.then(step);
    return project.work;
  }

  private async reload(folder: vscode.WorkspaceFolder, project: ProjectTasks): Promise<void> {
    await this.enqueue(project, async () => {
      const list = await readTasks(folder.uri.fsPath)
        .catch(() => ({ tasks: [], damaged: [{ file: '' }] }));
      // A change that still waits is newer than its file.
      const waiting = project.tasks.filter(({ file }) => project.waiting.has(file));
      project.tasks = [
        ...list.tasks.filter(({ file }) => !project.waiting.has(file)), ...waiting,
      ];
      project.damaged = list.damaged;
    });
    this.changed.fire();
  }

  private async write(folder: vscode.WorkspaceFolder, file: string): Promise<boolean> {
    const project = this.open(folder);
    project.waiting.add(file);
    this.changed.fire();
    let isWritten = true;
    await this.enqueue(project, async () => {
      project.waiting.delete(file);
      const task = project.tasks.find((item) => item.file === file);
      if (!task) {
        return;
      }
      try {
        task.source = await writeTask(folder.uri.fsPath, task);
      } catch (error) {
        isWritten = false;
        const path = TASK_DIRECTORY + '/' + file;
        void vscode.window.showErrorMessage(error instanceof TaskConflictError
          ? vscode.l10n.t('{0} was changed elsewhere, so your last change was not saved.', path)
          : vscode.l10n.t('The writing task could not be saved in {0}.', path));
      }
    });
    if (!isWritten) {
      // Shows what the file really says, instead of a change that would be lost later.
      await this.reload(folder, project);
    }
    return isWritten;
  }
}
