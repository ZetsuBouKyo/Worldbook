import * as vscode from 'vscode';
import { IdAllocationError } from '../core/entry';
import { ConfigError } from '../core/project-config';
import type { ProjectConfig } from '../core/project-config';
import { describeConfigError, toRange } from './config-messages';
import { createEntry, TemplateFieldsError, TemplateMissingError } from './entry-files';
import type { EntryFilter } from '../core/entry-filter';
import { chooseFilter, pickEntry } from './entry-picker';
import type { LiveProjects } from './live-projects';
import { initializeProject, ProjectPathError, readProject } from './project-files';

export async function withFolder<T>(
  action: (folder: vscode.WorkspaceFolder, file: vscode.Uri) => Promise<T>,
  preferred?: vscode.WorkspaceFolder,
): Promise<T | undefined> {
  const { workspace, window, l10n } = vscode;
  const folders = workspace.workspaceFolders ?? [];
  const folder = preferred ?? (folders.length > 1
    ? await window.showWorkspaceFolderPick({
        placeHolder: l10n.t('Choose a Worldbook project folder'),
      })
    : folders[0]);
  if (!folder && folders.length > 1) {
    return;
  }
  if (!folder || folder.uri.scheme !== 'file') {
    void window.showWarningMessage(l10n.t('Open a local folder to use Worldbook.'));
    return;
  }
  const file = vscode.Uri.joinPath(folder.uri, '.worldbook', 'config.yaml');
  if (workspace.textDocuments.some((doc) => doc.uri.fsPath === file.fsPath && doc.isDirty)) {
    void window.showWarningMessage(l10n.t('Save the project configuration before continuing.'));
    return;
  }
  try {
    return await action(folder, file);
  } catch (error) {
    if (error instanceof IdAllocationError) {
      void window.showErrorMessage(
        l10n.t('Could not reserve a unique ID. Try creating the entry again.'),
      );
    } else if (error instanceof TemplateMissingError) {
      void window.showErrorMessage(l10n.t(
        'Nothing was created: .worldbook/templates/{0} is missing. Run "Worldbook: Initialize Project" to restore the built-in templates.',
        error.template));
    } else if (error instanceof TemplateFieldsError) {
      void window.showErrorMessage(l10n.t(
        'Nothing was created: the fields at the start of .worldbook/templates/{0} are not valid. Check the YAML between the --- lines.',
        error.template));
    } else if (error instanceof ConfigError) {
      const open = l10n.t('Open configuration');
      const { place = { line: 1, column: 1, length: 0 } } = error;
      void window.showErrorMessage(
        l10n.t('Invalid .worldbook/config.yaml, line {0}: {1}',
          place.line, describeConfigError(error)),
        open,
      ).then(async (choice) => {
        if (choice === open) {
          await window.showTextDocument(file, { selection: toRange(place) });
        }
      });
    } else if (error instanceof ProjectPathError) {
      void window.showErrorMessage(
        l10n.t('Worldbook found a link or an unexpected file type. Check the project paths.'),
      );
    } else {
      void window.showErrorMessage(
        l10n.t('Worldbook could not access the project files. Check permissions and retry.'),
      );
    }
  }
}

/** The file being edited decides the project. Without one, commands let the author choose. */
export function findActiveFolder(): vscode.WorkspaceFolder | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  return uri && vscode.workspace.getWorkspaceFolder(uri);
}

/** Reads the saved configuration, or tells the author that the folder has none. */
export async function requireConfig(
  folder: vscode.WorkspaceFolder,
): Promise<ProjectConfig | undefined> {
  const config = await readProject(folder.uri.fsPath);
  if (!config) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('Initialize this folder as a Worldbook project first.'),
    );
  }
  return config;
}

export function registerProjectCommands(
  context: vscode.ExtensionContext,
  projects: LiveProjects,
): void {
  const { commands, window, l10n } = vscode;

  const search = (query: string, choice: EntryFilter | 'ask' = {}) => withFolder(async (folder) => {
    const index = await projects.current(folder);
    if (!index) {
      void window.showWarningMessage(
        l10n.t('Initialize this folder as a Worldbook project first.'),
      );
      return;
    }
    const filter = choice === 'ask' ? await chooseFilter(folder.name, index) : choice;
    const entry = filter && await pickEntry(folder.name, index, query, undefined, filter);
    if (!entry) {
      return;
    }
    const file = vscode.Uri.joinPath(folder.uri, entry.path);
    await window.showTextDocument(file, { preview: false });
    return { id: entry.id, path: file.fsPath };
  }, findActiveFolder());

  context.subscriptions.push(
    commands.registerCommand('worldbook.createEntry', (request?: unknown) =>
      withFolder(async (folder) => {
        const config = await requireConfig(folder);
        if (!config) {
          return;
        }
        const supplied = request && typeof request === 'object' &&
          'type' in request && typeof request.type === 'string' &&
          'name' in request && typeof request.name === 'string'
          ? { key: request.type, name: request.name }
          : undefined;
        const key = supplied?.key ?? (await window.showQuickPick(
          config.types.map(({ key, label, directory }) => ({ key, label, detail: directory })),
          { title: l10n.t('Choose an entry type') },
        ))?.key;
        if (!key) {
          return;
        }
        const name = supplied?.name ?? await window.showInputBox({
          prompt: l10n.t('Enter a name or leave blank for an unnamed draft.'),
        });
        if (name === undefined) {
          return;
        }
        const entry = await createEntry(folder.uri.fsPath, config, key, name);
        projects.schedule(vscode.Uri.file(entry.path));
        await window.showTextDocument(vscode.Uri.file(entry.path), { preview: false });
        return entry;
      }, findActiveFolder()),
    ),
    commands.registerCommand('worldbook.initializeProject', () =>
      withFolder(async (folder, file) => {
        const result = await initializeProject(
          folder.uri.fsPath,
          context.asAbsolutePath('templates'),
        );
        const message = l10n.t(
          'Worldbook: {0} is ready. Added {1} files. Existing files were preserved.',
          folder.name,
          result.created,
        );
        const open = l10n.t('Open configuration');
        void window.showInformationMessage(message, open).then((choice) => {
          if (choice === open) {
            void window.showTextDocument(file);
          }
        });
        return result;
      }),
    ),
    commands.registerCommand('worldbook.searchEntries', (query?: unknown) =>
      search(typeof query === 'string' ? query : '')),
    commands.registerCommand('worldbook.filterEntries', (filter?: unknown) =>
      search('', filter && typeof filter === 'object' ? filter : 'ask')),
    commands.registerCommand('worldbook.rebuildIndex', () =>
      withFolder(async (folder) => {
        const index = await projects.rebuild(folder);
        if (!index) {
          void window.showWarningMessage(
            l10n.t('Initialize this folder as a Worldbook project first.'),
          );
          return;
        }
        const result = { entries: index.entries.length, problemFiles: index.problems.length };
        void window.showInformationMessage(l10n.t(
          'Worldbook: Indexed {0} entries in {1}. Files with problems: {2}.',
          result.entries,
          folder.name,
          result.problemFiles,
        ));
        return result;
      }, findActiveFolder()),
    ),
    commands.registerCommand('worldbook.showTypes', () =>
      withFolder(async (folder, file) => {
        const config = await readProject(folder.uri.fsPath);
        if (!config) {
          void window.showWarningMessage(
            l10n.t('Initialize this folder as a Worldbook project first.'),
          );
          return;
        }
        const items = config.types.map(({ label, key, directory, prefix }) => ({
          label,
          description: key + ' · ' + prefix,
          detail: directory,
        }));
        void window.showQuickPick(items, {
          title: l10n.t('Entry types in {0}', folder.name),
          matchOnDescription: true,
          matchOnDetail: true,
        }).then((choice) => {
          if (choice) {
            void window.showTextDocument(file);
          }
        });
        return config.types;
      }, findActiveFolder()),
    ),
  );
}
