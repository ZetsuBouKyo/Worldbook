import { join } from 'node:path';
import * as vscode from 'vscode';
import { PROPOSAL_DIRECTORY, renderProposal } from '../core/proposal';
import { getModeLabel } from './context-labels';
import type { ContextView } from './context-view';
import { findActiveFolder, requireConfig, withFolder } from './project-commands';
import { createMissing, ensureDirectory } from './project-files';
import { getTimestamp } from './timestamp';

export function registerProposalCommands(
  context: vscode.ExtensionContext,
  view: ContextView,
): void {
  const { commands, env, l10n, window } = vscode;
  context.subscriptions.push(
    commands.registerCommand('worldbook.saveProposal', (supplied?: unknown) =>
      withFolder(async (folder) => {
        const config = await requireConfig(folder);
        if (!config) {
          return;
        }
        const reply = typeof supplied === 'string' ? supplied : await env.clipboard.readText();
        if (!reply.trim()) {
          void window.showWarningMessage(
            l10n.t('Copy the reply first, then save it as a proposal.'));
          return;
        }
        const snapshot = await view.getSnapshot(folder);
        const now = new Date();
        const content = renderProposal(config.language, now, reply, {
          mode: snapshot ? getModeLabel(snapshot.task.mode) : '—',
          instruction: snapshot?.task.instruction ?? '',
          sources: snapshot?.result.items.map(({ entry }) => entry.id) ?? [],
        });
        const directory = await ensureDirectory(folder.uri.fsPath, PROPOSAL_DIRECTORY);
        const name = join(directory, getTimestamp(now));
        let path = name + '.md';
        for (let copy = 2; !await createMissing(path, content); copy++) {
          path = name + '-' + copy + '.md';
        }
        await window.showTextDocument(vscode.Uri.file(path), { preview: false });
        return path;
      }, findActiveFolder())),
  );
}
