import { deepStrictEqual, ok } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

/** Runs in a project whose chores have statuses of their own and stay out of the search. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  await vscode.extensions.getExtension('ZetsuBouKyo.worldbook')!.activate();
  const document = await vscode.workspace.openTextDocument(join(root, 'notes/chores/T-002.md'));
  await vscode.window.showTextDocument(document);
  const suggest = async (after: string) => {
    const at = document.getText().indexOf(after) + after.length;
    const { items } = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', document.uri, document.positionAt(at));
    return items.filter(({ kind }) => kind === vscode.CompletionItemKind.EnumMember ||
      kind === vscode.CompletionItemKind.Reference)
      .map(({ label, insertText }) => [
        typeof label === 'string' ? label : label.label,
        typeof label === 'string' ? undefined : label.description, insertText]);
  };
  const values = ['ready', 'in_progress', 'done'];
  deepStrictEqual((await suggest('status: re')).map(([label]) => label), values);
  deepStrictEqual(await suggest('visibility: '),
    [['author', 'Only for the author', 'author'], ['player', 'May be shown to players', 'player']]);
  deepStrictEqual((await suggest('depends_on: [')).map(([, id]) => id).sort(), ['T-001', 'T-002']);

  const problems = () => vscode.languages.getDiagnostics()
    .flatMap(([, list]) => list.filter(({ source }) => source === 'Worldbook')
      .map(({ message }) => message));
  const until = async (isDone: () => boolean) => {
    for (const deadline = Date.now() + 8000; !isDone();) {
      ok(Date.now() < deadline, problems().join('\n') || 'no problem was reported');
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  writeFileSync(join(root, 'notes/chores/T-001.md'), '---\nid: T-001\ntype: chore\nstatus: draft\n---\n');
  await until(() => problems().join() === 'The value of "status" is not valid.');
  writeFileSync(join(root, 'notes/chores/T-001.md'), '---\nid: T-001\ntype: chore\nstatus: done\n---\n');
  await until(() => !problems().length);
  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
