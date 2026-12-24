import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';

const events = { 'fog-harbor': 'evt_n7d4k2q9w3xp', 'star-harbor': 'evt_r2n8v7f4s5k9' };

/** Runs twice on the same projects, in hosts that share no user data. */
export async function run(): Promise<void> {
  const session = process.env.WORLDBOOK_TEST_SESSION;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const event = events[folder.name as keyof typeof events];
    const source = vscode.Uri.joinPath(folder.uri, 'notes/lore/events', event + '.md');
    const memo = vscode.Uri.joinPath(folder.uri, '.worldbook/memo.md');
    const read = () => readFileSync(memo.fsPath, 'utf8').trimEnd().split(/\r?\n/).slice(1);
    await vscode.window.showTextDocument(source,
      { selection: new vscode.Range(2, 0, 2, 0) });
    if (session === '1') {
      await vscode.commands.executeCommand('worldbook.addMemo', '續寫 ' + folder.name);
    } else {
      strictEqual(await vscode.commands.executeCommand('worldbook.openMemo'), memo.fsPath);
      const editor = vscode.window.activeTextEditor!;
      strictEqual(editor.document.uri.fsPath, memo.fsPath);
      strictEqual(editor.selection.active.line, editor.document.lineCount - 1);
      await vscode.commands.executeCommand('worldbook.addMemo', '第二次');
      await vscode.commands.executeCommand('worldbook.rebuildIndex');
    }
    const lines = read();
    strictEqual(lines.length, Number(session));
    match(lines[0]!, new RegExp('^- \\d{4}-\\d\\d-\\d\\d 續寫 ' + folder.name +
      ' \\(\\[.*' + event + '\\.md\\]\\(\\.\\./notes/lore/events/' + event + '\\.md#L3\\)\\)$'));
    if (session === '2') {
      match(lines[1]!, /第二次$/);
    }
  }
  deepStrictEqual(vscode.languages.getDiagnostics().flatMap(([, items]) => items)
    .filter(({ source }) => source === 'Worldbook'), []);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
