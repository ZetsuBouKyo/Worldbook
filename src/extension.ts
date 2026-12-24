import * as vscode from 'vscode';
import { registerProjectCommands } from './editor/project-commands';

export function activate(context: vscode.ExtensionContext): void {
  registerProjectCommands(context);
  context.subscriptions.push(
    vscode.commands.registerCommand('worldbook.showStatus', () => {
      const message = vscode.l10n.t('Worldbook is active.');
      void vscode.window.showInformationMessage(message);
      return message;
    }),
  );
}
