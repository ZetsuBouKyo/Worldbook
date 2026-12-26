import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';

const CREW = 'notes/organizations/org_71hiztc64w2u.md';
const LAMP = 'notes/organizations/org_4qaa9i1n5hjh.md';
const CUSTOMS = 'notes/organizations/org_mv4f9tg693wo.md';
const HATRED = 'notes/relationships/rel_yan0ah7yddw3.md';

/** Runs in the example about a crew. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { graph, related } = await extension.activate();
  const open = (path: string) => vscode.window.showTextDocument(
    vscode.Uri.file(join(root, path)), { preview: false, viewColumn: vscode.ViewColumn.One });
  const until = async <T>(read: () => Promise<T | undefined>, message: string): Promise<T> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const result = await read();
      if (result !== undefined) {
        return result;
      }
      ok(Date.now() < deadline, message);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const readSide = async () => Object.fromEntries(await Promise.all((await related.getChildren())
    .map(async (group) => [related.getTreeItem(group).label, (await related.getChildren(group))
      .map((item) => related.getTreeItem(item))
      .map(({ label, description }) => label + ' | ' + description).sort()] as const)));
  const findCircle = (path: string) => vscode.languages
    .getDiagnostics(vscode.Uri.file(join(root, path))).find(({ code }) => code === 'group-cycle');

  // Members through another group name it, and both ends list the relation.
  await open(CREW);
  const side = await readSide();
  deepStrictEqual(side.Members, ['守燈的位置 | 群組', '掌舵人 | 角色']);
  deepStrictEqual(side['Members through other groups'],
    ['添油的弟弟 | 角色 · through 守燈的位置', '點燈的姊姊 | 角色 · through 守燈的位置']);
  deepStrictEqual(side.Relationships, ['追查 ← 霧稅關 | 霧稅關追查夜航隊']);
  await open(CUSTOMS);
  strictEqual((await readSide()).Relationships!.length, 2);

  // A field for characters and groups completes both, and resolves a group.
  const relation = await open(HATRED);
  const text = relation.document.getText();
  const at = relation.document.positionAt(text.indexOf('to: ') + 4);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider', relation.document.uri, at.translate(0, 2));
  ok(hovers.some(({ contents }) => contents.some((content) =>
    (content as vscode.MarkdownString).value.includes('霧稅關'))));
  const places = await vscode.commands.executeCommand<vscode.Location[]>(
    'vscode.executeDefinitionProvider', relation.document.uri, at.translate(0, 2));
  ok(places.some((place) => place.uri.path.endsWith(CUSTOMS)));
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', relation.document.uri, at);
  const labels = list.items.map(({ label }) => typeof label === 'string' ? label : label.label);
  ok(['掌舵人', '夜航隊'].every((name) => labels.some((label) => label.includes(name))), labels.join());

  // Groups at the end of a relation show their type, like the one in the middle.
  await open(CREW);
  await vscode.commands.executeCommand('worldbook.showRelationGraph');
  const crew = await until(async () => {
    const content = await graph.refresh();
    return content?.middle === CREW ? content : undefined;
  }, 'the group was not followed');
  deepStrictEqual(crew.cards.map(({ label, type }) => label + (type ? ' ' + type : '')).sort(),
    ['夜航隊 群組', '掌舵人', '添油的弟弟', '霧稅關 群組', '點燈的姊姊'].sort());
  deepStrictEqual([crew.lines.length, crew.layout!.spokes.length], [2, 3]);
  match(crew.summary, /^Characters: 3 · 群組: 1 · Lines: 2$/);
  const details = (await graph.select({ path: CUSTOMS }))!.details!;
  deepStrictEqual([details.title, details.rows.length, details.canCenter], ['霧稅關', 2, true]);
  const line = crew.lines.find(({ text: words }) => words.includes('追查'))!;
  const pair = (await graph.select({ line: line.key }))!.details!;
  deepStrictEqual(pair.rows.map(({ text: words }) => words), ['霧稅關 → 夜航隊, 追查']);
  match((await graph.setMode('project'))!.summary,
    /^Characters: 3 · 群組: 2 · Lines: 3 · Characters without a line: 1$/);

  // A group inside itself is an error. The side view and the graph still work.
  const editor = await open(CREW);
  strictEqual(findCircle(CREW) ?? findCircle(LAMP), undefined);
  await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), 'organizations: [org_4qaa9i1n5hjh]\n'));
  const circle = await until(async () => findCircle(LAMP) ?? findCircle(CREW), 'the circle was not reported');
  strictEqual(circle.severity, vscode.DiagnosticSeverity.Error);
  match(circle.message, /^This group would belong to itself: .+ → .+ → /);
  strictEqual((await readSide())['Members through other groups']!.length, 2);
  await graph.setMode('follow');
  strictEqual((await graph.refresh())!.cards.length, 5);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until(async () => findCircle(LAMP) ?? findCircle(CREW) ? undefined : true, 'the circle stayed');

  // A configuration that cannot be used points to the wrong type.
  const config = vscode.Uri.file(join(root, '.worldbook/config.yaml'));
  const source = (await vscode.workspace.openTextDocument(config)).getText();
  writeFileSync(config.fsPath, source.replace('to: {target: character, also: [organization]}',
    'to: {target: character, also: [crew]}'));
  const problem = await until(async () => vscode.languages.getDiagnostics(config)[0], 'no problem was shown');
  match(problem.message, /names a type that is not declared/);
  strictEqual(problem.range.start.line, source.split('\n').findIndex((row) => row.includes(' to: {')));
  writeFileSync(config.fsPath, source);
  await until(async () => vscode.languages.getDiagnostics(config).length ? undefined : true, 'the problem stayed');

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
