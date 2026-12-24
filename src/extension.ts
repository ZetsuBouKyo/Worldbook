import * as vscode from 'vscode';
import { registerCharacterCommands } from './editor/character-commands';
import { LiveProjects } from './editor/live-projects';
import { registerProjectCommands } from './editor/project-commands';
import { registerReferenceProviders } from './editor/reference-providers';

export function activate(context: vscode.ExtensionContext): void {
  const projects = new LiveProjects();
  registerProjectCommands(context, projects);
  registerCharacterCommands(context, projects);
  registerReferenceProviders(context, projects);
  context.subscriptions.push(
    projects,
    vscode.commands.registerCommand('worldbook.showStatus', () => {
      const message = vscode.l10n.t('Worldbook is active.');
      void vscode.window.showInformationMessage(message);
      return message;
    }),
  );
}
