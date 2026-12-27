import * as vscode from 'vscode';
import type { NameStatus } from '../core/entry-parser';
import { parseEntry } from '../core/entry-parser';
import { renameEntry } from '../core/rename';
import { findDocumentEntry } from './active-entry';
import type { ProjectEntry } from './active-entry';
import type { ImpactView } from './impact-view';
import type { LiveProjects } from './live-projects';
import { changeEntryType, isTypeRequest } from './type-change-command';

interface RenameRequest {
  name: string;
  isTemporary: boolean;
  keepsFormerName: boolean;
}

async function askRename(
  oldName: string | undefined,
  nameStatus: NameStatus | undefined,
): Promise<RenameRequest | undefined> {
  const { l10n, window } = vscode;
  const name = (await window.showInputBox({
    prompt: l10n.t('New name. The ID and the file name stay the same.'),
    value: oldName ?? '',
    ignoreFocusOut: true,
    validateInput: (value) => value.trim() ? undefined : l10n.t('Enter a name.'),
  }))?.trim();
  if (!name || name === oldName) {
    return undefined;
  }
  let isTemporary = false;
  if (nameStatus !== 'confirmed') {
    const settled = l10n.t('This name is final');
    const choice = await window.showQuickPick(
      [settled, l10n.t('This is still a temporary name')], { ignoreFocusOut: true });
    if (choice === undefined) {
      return undefined;
    }
    isTemporary = choice !== settled;
  }
  if (oldName === undefined) {
    return { name, isTemporary, keepsFormerName: false };
  }
  const keep = l10n.t('Keep "{0}" as a former name', oldName);
  const choice = await window.showQuickPick([
    { label: keep, detail: l10n.t('Searching for it still finds this entry.') },
    { label: l10n.t('Do not keep it') },
  ], { ignoreFocusOut: true });
  return choice && { name, isTemporary, keepsFormerName: choice.label === keep };
}

function isRenameRequest(value: unknown): value is RenameRequest {
  return !!value && typeof value === 'object' && 'name' in value &&
    typeof value.name === 'string' && !!value.name.trim();
}

export function registerMaintenanceCommands(
  context: vscode.ExtensionContext,
  projects: LiveProjects,
  view: ImpactView,
): void {
  const { commands, l10n, window, workspace } = vscode;

  async function requireEntry(): Promise<ProjectEntry | undefined> {
    const found = await findDocumentEntry(projects, window.activeTextEditor?.document);
    if (!found) {
      void window.showWarningMessage(l10n.t('Open an entry of a Worldbook project first.'));
    }
    return found;
  }

  context.subscriptions.push(
    commands.registerCommand('worldbook.showImpact', async (node?: Partial<ProjectEntry> & {
      project?: ProjectEntry; item?: { entry: ProjectEntry['entry'] };
      mention?: { entry: ProjectEntry['entry'] };
    }) => {
      // Items of the side views name their own entry. Otherwise the open file decides.
      const entry = node?.entry ?? node?.item?.entry ?? node?.mention?.entry;
      const folder = node?.folder ?? node?.project?.folder;
      const index = node?.index ?? node?.project?.index;
      const found = entry && folder && index ? { entry, folder, index } : await requireEntry();
      if (found) {
        await view.show(found);
      }
    }),
    commands.registerCommand('worldbook.impactDepth', async (supplied?: unknown) => {
      if (typeof supplied === 'number') {
        view.setDepth(supplied);
        return;
      }
      const current = view.getDepth();
      const choice = await window.showQuickPick([
        ...[1, 2, 3, 5].map((depth) => ({
          label: depth === 1 ? l10n.t('Direct references only') : l10n.t('{0} layers', depth),
          depth, description: '',
        })),
        { label: l10n.t('Every layer'), depth: 0, description: '' },
        {
          label: l10n.t('Use the setting'), depth: undefined,
          description: 'worldbook.impact.depth',
        },
      ].map((item) => (item.depth === 0 ? Infinity : item.depth) === current
        ? { ...item, description: l10n.t('Current') }
        : item), { title: l10n.t('Layers to follow in this list') });
      if (choice) {
        view.setDepth(choice.depth);
      }
    }),
    commands.registerCommand('worldbook.changeEntryType', async (supplied?: unknown) => {
      const document = window.activeTextEditor?.document;
      const found = await requireEntry();
      return !!document && !!found && changeEntryType(
        projects, view, document, found, isTypeRequest(supplied) ? supplied : undefined);
    }),
    commands.registerCommand('worldbook.renameEntry', async (supplied?: unknown) => {
      const document = window.activeTextEditor?.document;
      const found = await requireEntry();
      if (!document || !found) {
        return false;
      }
      const { entry, index } = found;
      const oldName = entry.name === entry.id ? undefined : entry.name;
      const request = isRenameRequest(supplied)
        ? supplied
        : await askRename(oldName, entry.nameStatus);
      if (!request) {
        return false;
      }
      // Read the text again, because it can change while the questions are open.
      const text = document.getText();
      const change = parseEntry(text, index.config).entry?.id === entry.id
        ? renameEntry(text, {
            nameField: index.config.nameField,
            name: request.name.trim(),
            nameStatus: request.isTemporary ? 'temporary' : 'confirmed',
            formerName: request.keepsFormerName ? oldName : undefined,
          })
        : undefined;
      if (!change) {
        void window.showWarningMessage(l10n.t(
          'Nothing was changed, because the name fields are written in an unusual way. ' +
          'Edit them by hand.'));
        return false;
      }
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(
        document.positionAt(change.start), document.positionAt(change.end)), change.text);
      if (!await workspace.applyEdit(edit)) {
        return false;
      }
      projects.schedule(document.uri);
      await view.show(found, oldName ?? entry.id);
      void window.showInformationMessage(l10n.t(
        'Renamed to "{0}". The file is not saved yet. Places that still use the old name are ' +
        'listed for review.', request.name.trim()));
      return true;
    }),
  );
}
