import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

/** Runs in a project whose chores have statuses of their own and stay out of the search. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  await vscode.extensions.getExtension('ZetsuBouKyo.worldbook')!.activate();
  const document = await vscode.workspace.openTextDocument(join(root, 'notes/chores/T-002.md'));
  const editor = await vscode.window.showTextDocument(document);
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
  writeFileSync(join(root, 'notes/chores/T-001.md'),
    '---\nid: T-001\ntype: chore\nstatus: done\nsize: [small]\ntools: [rope, "lamp", saw]\n---\n');
  await until(() => problems().length === 2);
  deepStrictEqual(problems(), [
    '"size" holds one value, not a list. To allow several, add "many: true" to the field in ' +
      '.worldbook/config.yaml.',
    'saw is not one of the values that .worldbook/config.yaml lists for "tools".',
  ]);
  const places = vscode.languages.getDiagnostics(vscode.Uri.file(join(root, 'notes/chores/T-001.md')))
    .map(({ range, severity }) => [range.start.line, range.start.character, range.end.character, severity]);
  deepStrictEqual(places, [[4, 6, 13, 1], [5, 22, 25, 1]]);
  writeFileSync(join(root, 'notes/chores/T-001.md'), '---\nid: T-001\ntype: chore\nsize: small\n---\n');
  await until(() => !problems().length);

  // Another provider counts how often VS Code opens the list, at any place.
  let openings = 0;
  const counter = vscode.languages.registerCompletionItemProvider(
    { scheme: 'file', language: 'markdown' },
    { provideCompletionItems: () => { openings++; return undefined; } });
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const move = async (after: string, source: string, command = '_moveTo', last = false) => {
    const text = document.getText();
    const at = document.positionAt((last ? text.lastIndexOf(after) : text.indexOf(after)) + after.length);
    const position = { lineNumber: at.line + 1, column: at.character + 1 };
    await vscode.commands.executeCommand(command, { source, position, viewPosition: position });
  };
  const count = async (act: () => Promise<void>) => {
    const before = openings;
    await act();
    await wait(700);
    return openings - before;
  };
  const close = () => vscode.commands.executeCommand('hideSuggestWidget');
  strictEqual(await count(() => move('size: sm', 'mouse')), 1, 'a value');
  // Accepting a choice replaces the value only, and does not open the list again.
  strictEqual(await count(async () => {
    await vscode.commands.executeCommand('selectNextSuggestion');
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
  }), 0, 'accepted');
  ok(document.getText().includes('\nsize: large # now\n'), document.getText());
  strictEqual(await count(() => move('visibility: ', 'mouse')), 1, 'an empty value');
  await close();
  strictEqual(await count(() => move('visibility: ', 'mouse')), 0, 'the same place again');
  strictEqual(await count(() => move('status: re', 'keyboard')), 0, 'the keyboard');
  strictEqual(await count(() => move('id: T-', 'mouse')), 0, 'another field');
  strictEqual(await count(() => move('depends_on: [', 'mouse')), 0, 'a reference');
  strictEqual(await count(() => move('size: sm', 'mouse', '_moveTo', true)), 0, 'the text');
  strictEqual(await count(async () => {
    await move('status: re', 'mouse');
    await move('status: read', 'mouse', '_moveToSelect');
  }), 0, 'a selection');
  const settings = vscode.workspace.getConfiguration('editor');
  await settings.update('suggestOnTriggerCharacters', false, vscode.ConfigurationTarget.Workspace);
  strictEqual(await count(() => move('status: re', 'mouse')), 0, 'turned off');
  await settings.update('suggestOnTriggerCharacters', undefined, vscode.ConfigurationTarget.Workspace);

  // Accepting the name of a list writes its brackets and goes on with the values.
  await move('# now', 'keyboard');
  await editor.edit((edit) => edit.insert(editor.selection.active, '\nto'));
  await vscode.commands.executeCommand('editor.action.triggerSuggest');
  await wait(700);
  ok(await count(async () => {
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
  }) > 0, 'the values after a name');
  ok(document.getText().includes('\ntools: []\n'), document.getText());
  await vscode.commands.executeCommand('acceptSelectedSuggestion');
  ok(document.getText().includes('\ntools: [rope]\n'), document.getText());
  counter.dispose();
  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
