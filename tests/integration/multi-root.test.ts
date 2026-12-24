import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import * as vscode from 'vscode';

const actor = 'notes/content/characters/chr_7km2x9qp4n8h.md';
const projects = {
  'fog-harbor': { event: 'evt_n7d4k2q9w3xp', names: ['港務長', '送信人'] },
  'star-harbor': { event: 'evt_r2n8v7f4s5k9', names: ['領航員', '送信人'] },
};

/** Opens copies of both P1 projects, whose characters share an ID. */
export async function run(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  deepStrictEqual(folders.map(({ name }) => name), process.env.WORLDBOOK_TEST_ROOTS?.split(','));
  await vscode.extensions.getExtension('worldbook-local.worldbook')?.activate();
  for (const folder of folders) {
    const { event, names } = projects[folder.name as keyof typeof projects];
    const eventUri = vscode.Uri.joinPath(folder.uri, 'notes/lore/events', event + '.md');
    const actorUri = vscode.Uri.joinPath(folder.uri, actor);
    const document = await vscode.workspace.openTextDocument(eventUri);
    const position = document.positionAt(document.getText().indexOf('chr_7km2x9qp4n8h') + 4);
    const paths = (locations: vscode.Location[]) => locations.map(({ uri }) => uri.toString());

    const definition = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeDefinitionProvider', eventUri, position);
    deepStrictEqual(paths(definition), [actorUri.toString()]);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', eventUri, position);
    const labels = list.items.filter((item) => item.detail?.endsWith('.md'))
      .map(({ label }) => typeof label === 'string' ? label : label.label);
    deepStrictEqual(labels.sort(), [...names].sort());
    const references = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeReferenceProvider', eventUri, position);
    ok(references.length >= 3);
    strictEqual(paths(references).every((uri) => uri.startsWith(folder.uri.toString() + '/')), true);

    // The link in the text of the character leads to the event of the same root.
    const character = await vscode.workspace.openTextDocument(actorUri);
    const link = character.positionAt(character.getText().indexOf('[[evt_') + 4);
    deepStrictEqual(paths(await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeDefinitionProvider', actorUri, link)), [eventUri.toString()]);
  }
  strictEqual(vscode.languages.getDiagnostics().flatMap(([, items]) => items)
    .filter(({ source }) => source === 'Worldbook').length, 0);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
