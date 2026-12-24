import * as vscode from 'vscode';
import { registerCharacterCommands } from './editor/character-commands';
import { registerEntryHints } from './editor/entry-hints';
import { LiveProjects } from './editor/live-projects';
import { registerMemoCommands } from './editor/memo-commands';
import { registerProjectCommands } from './editor/project-commands';
import { registerReferenceProviders } from './editor/reference-providers';
import { RelatedView } from './editor/related-view';

/** Views exposed so that host tests can read what they show. */
export interface WorldbookViews {
  related: RelatedView;
}

export function activate(context: vscode.ExtensionContext): WorldbookViews {
  const projects = new LiveProjects();
  registerProjectCommands(context, projects);
  registerCharacterCommands(context, projects);
  registerMemoCommands(context);
  registerReferenceProviders(context, projects);
  registerEntryHints(context, projects);
  const related = new RelatedView(context, projects);
  context.subscriptions.push(
    projects,
    vscode.commands.registerCommand('worldbook.showStatus', () => {
      const message = vscode.l10n.t('Worldbook is active.');
      void vscode.window.showInformationMessage(message);
      return message;
    }),
  );
  return { related };
}
