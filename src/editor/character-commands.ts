import { basename, relative } from 'node:path';
import * as vscode from 'vscode';
import type { ProjectConfig } from '../core/project-config';
import { renderSourcedDraft } from '../core/sourced-draft';
import { createEntry } from './entry-files';
import type { CreatedEntry } from './entry-files';
import type { LiveProjects } from './live-projects';
import { requireConfig, withFolder } from './project-commands';

const CHARACTER_TYPE = 'character';

// Projects can rename or remove the built-in type, so fall back to asking.
async function chooseType(config: ProjectConfig): Promise<string | undefined> {
  if (config.types.some(({ key }) => key === CHARACTER_TYPE)) {
    return CHARACTER_TYPE;
  }
  return (await vscode.window.showQuickPick(
    config.types.map(({ key, label, directory }) => ({ key, label, detail: directory })),
    { title: vscode.l10n.t('Choose an entry type') },
  ))?.key;
}

export function registerCharacterCommands(
  context: vscode.ExtensionContext,
  projects: LiveProjects,
): void {
  const { commands, window, l10n } = vscode;

  async function createDraft(
    folder: vscode.WorkspaceFolder,
    config: ProjectConfig,
    type: string,
    content: string,
  ): Promise<CreatedEntry> {
    const entry = await createEntry(folder.uri.fsPath, config, type, '', undefined, content);
    const file = vscode.Uri.file(entry.path);
    projects.schedule(file);
    await window.showTextDocument(file, { preview: false });
    return entry;
  }

  context.subscriptions.push(
    commands.registerCommand('worldbook.createCharacter', (supplied?: unknown) => {
      const uri = window.activeTextEditor?.document.uri;
      return withFolder(async (folder) => {
        const config = await requireConfig(folder);
        const type = config && await chooseType(config);
        if (!config || !type) {
          return;
        }
        const idea = typeof supplied === 'string' ? supplied : await window.showInputBox({
          prompt: l10n.t('Write one sentence about this character. Name and portrait can wait.'),
          ignoreFocusOut: true,
        });
        return idea === undefined ? undefined : createDraft(folder, config, type, idea);
      }, uri && vscode.workspace.getWorkspaceFolder(uri));
    }),
    commands.registerCommand('worldbook.createCharacterFromSource', (supplied?: unknown) => {
      const editor = window.activeTextEditor;
      const document = editor?.document;
      const owner = document && vscode.workspace.getWorkspaceFolder(document.uri);
      if (!editor || !owner || document.uri.scheme !== 'file' ||
          document.languageId !== 'markdown') {
        void window.showWarningMessage(
          l10n.t('Open a saved Markdown file of this project to use it as the source.'),
        );
        return;
      }
      // Read the selection now, because the pickers below can move it.
      const quote = document.getText(editor.selection);
      const line = quote.trim() ? editor.selection.start.line + 1 : undefined;
      return withFolder(async (folder) => {
        const config = await requireConfig(folder);
        const type = config && await chooseType(config);
        const directory = config?.types.find(({ key }) => key === type)?.directory;
        if (!config || !type || !directory) {
          return;
        }
        const path = relative(folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
        const index = await projects.current(folder);
        const label = index?.entries.find((entry) => entry.path === path)?.name ?? basename(path);
        let idea: string | undefined;
        if (line === undefined) {
          idea = typeof supplied === 'string' ? supplied : await window.showInputBox({
            title: l10n.t('Create a character from {0}', label),
            prompt: l10n.t(
              'Write one sentence about this character. Name and portrait can wait.'),
            ignoreFocusOut: true,
          });
          if (idea === undefined) {
            return;
          }
        }
        return createDraft(folder, config, type, renderSourcedDraft(
          directory, config.language, { path, label, line },
          line === undefined ? { idea } : { quote }));
      }, owner);
    }),
  );
}
