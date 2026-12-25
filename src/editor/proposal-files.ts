import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { PROPOSAL_DIRECTORY, readProposal, writeProposal } from '../core/proposal';
import type { Proposal } from '../core/proposal';
import { inspect } from './project-files';

export interface ProposalFile {
  folder: vscode.WorkspaceFolder;
  uri: vscode.Uri;
  name: string;
  text: string;
  /** Undefined when the front matter is damaged. */
  proposal?: Proposal;
}

/** Whether the document is a reply of this root that still waits in the proposal folder. */
export function isProposal(folder: vscode.WorkspaceFolder, uri: vscode.Uri): boolean {
  const directory = vscode.Uri.joinPath(folder.uri, PROPOSAL_DIRECTORY).path.toLowerCase() + '/';
  return uri.scheme === 'file' && uri.path.toLowerCase().startsWith(directory) &&
    /\.md$/i.test(uri.path);
}

/** Lists the replies directly in the folder, newest first. Subfolders can hold finished ones. */
export async function listProposals(folder: vscode.WorkspaceFolder): Promise<ProposalFile[]> {
  let directory = folder.uri.fsPath;
  for (const part of PROPOSAL_DIRECTORY.split('/')) {
    directory = join(directory, part);
    if (!await inspect(directory, true)) {
      return [];
    }
  }
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((item) => item.isFile() && /\.md$/i.test(item.name))
    .map(({ name }) => name).sort().reverse();
  const files = await Promise.all(names.map(async (name): Promise<ProposalFile[]> => {
    const uri = vscode.Uri.file(join(directory, name));
    // An open file can hold newer text than the disk.
    const open = vscode.workspace.textDocuments
      .find((document) => document.uri.toString() === uri.toString());
    const text = open?.getText() ?? await readFile(uri.fsPath, 'utf8').catch(() => undefined);
    return text === undefined ? [] : [{ folder, uri, name, text, proposal: readProposal(text) }];
  }));
  return files.flat();
}

/**
 * Applies one change to the present version of a proposal and saves it. `change` returns
 * undefined to leave the file alone.
 */
export async function updateProposal(
  uri: vscode.Uri,
  change: (proposal: Proposal) => Pick<Proposal, 'status' | 'items'> | undefined,
): Promise<boolean> {
  const document = await vscode.workspace.openTextDocument(uri);
  const text = document.getText();
  const proposal = readProposal(text);
  const next = proposal && change(proposal);
  if (!next) {
    return false;
  }
  const { start, end, text: replacement } = writeProposal(text, next);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri,
    new vscode.Range(document.positionAt(start), document.positionAt(end)), replacement);
  return await vscode.workspace.applyEdit(edit) && document.save();
}
