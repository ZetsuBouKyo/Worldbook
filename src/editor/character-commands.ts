import * as vscode from 'vscode';
import type { ProjectConfig } from '../core/project-config';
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
  );
}
