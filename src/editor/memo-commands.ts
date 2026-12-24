import { relative } from 'node:path';
import * as vscode from 'vscode';
import { MEMO_DIRECTORY, MEMO_PATH, renderMemoHeading, renderMemoItem } from '../core/memo';
import type { ProjectConfig } from '../core/project-config';
import { findActiveFolder, requireConfig, withFolder } from './project-commands';
import { createMissing, ensureDirectory } from './project-files';

/** Opens the memo, an ordinary file of the project that no cache can replace or remove. */
async function openMemo(
  folder: vscode.WorkspaceFolder,
  config: ProjectConfig,
): Promise<vscode.TextDocument> {
  await ensureDirectory(folder.uri.fsPath, MEMO_DIRECTORY);
  const file = vscode.Uri.joinPath(folder.uri, MEMO_PATH);
  await createMissing(file.fsPath, renderMemoHeading(config.language));
  return vscode.workspace.openTextDocument(file);
}

export function registerMemoCommands(context: vscode.ExtensionContext): void {
  const { commands, window, workspace, l10n } = vscode;
  context.subscriptions.push(
    commands.registerCommand('worldbook.openMemo', () =>
      withFolder(async (folder) => {
        const config = await requireConfig(folder);
        if (!config) {
          return;
        }
        const document = await openMemo(folder, config);
        const end = document.lineAt(document.lineCount - 1).range.end;
        await window.showTextDocument(document,
          { preview: false, selection: new vscode.Range(end, end) });
        return document.uri.fsPath;
      }, findActiveFolder()),
    ),
    commands.registerCommand('worldbook.addMemo', (supplied?: unknown) => {
      const editor = window.activeTextEditor;
      const uri = editor?.document.uri;
      const owner = findActiveFolder();
      const line = editor ? editor.selection.start.line + 1 : 1;
      return withFolder(async (folder) => {
        const config = await requireConfig(folder);
        if (!config) {
          return;
        }
        const text = typeof supplied === 'string' ? supplied : await window.showInputBox({
          title: l10n.t('Writing memo for {0}', folder.name),
          prompt: l10n.t('What should you pick up next time?'),
          ignoreFocusOut: true,
        });
        if (!text?.trim()) {
          return;
        }
        const path = owner && uri?.scheme === 'file'
          ? relative(folder.uri.fsPath, uri.fsPath).replaceAll('\\', '/')
          : undefined;
        const source = path && path !== MEMO_PATH ? { path, label: path, line } : undefined;
        const document = await openMemo(folder, config);
        // Edit the open document, so that unsaved memo text is kept.
        const end = document.lineAt(document.lineCount - 1).range.end;
        const edit = new vscode.WorkspaceEdit();
        edit.insert(document.uri, end,
          (end.character ? '\n' : '') + renderMemoItem(new Date(), text, source) + '\n');
        if (!await workspace.applyEdit(edit) || !await document.save()) {
          void window.showErrorMessage(
            l10n.t('The memo could not be saved. Check .worldbook/memo.md.'));
          return;
        }
        void window.showInformationMessage(l10n.t('Added to the writing memo of {0}.', folder.name));
        return document.uri.fsPath;
      }, owner);
    }),
  );
}
