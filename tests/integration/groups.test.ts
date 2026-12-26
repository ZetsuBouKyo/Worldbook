import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';

const CREW = 'notes/organizations/org_71hiztc64w2u.md';
const HUNT = 'notes/relationships/rel_6wfyma76k9aj.md';
const LAMP = 'notes/organizations/org_4qaa9i1n5hjh.md';
const CUSTOMS = 'notes/organizations/org_mv4f9tg693wo.md';
const HATRED = 'notes/relationships/rel_yan0ah7yddw3.md';
const BOY = 'notes/characters/chr_bmxr9djwjo43.md';
const HELM = 'notes/characters/chr_fpxumdljvegs.md';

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
  const findSide = async (group: string, name: string) => {
    const parent = (await related.getChildren()).find((item) => related.getTreeItem(item).label === group)!;
    return (await related.getChildren(parent)).find((item) =>
      String(related.getTreeItem(item).label).includes(name))!;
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
  deepStrictEqual(side.Members,
    ['守燈的位置 | 群組', '掌舵人 | 角色', '收繩人 | 角色 · 隊員', '數客人的人 | 角色'].sort());
  deepStrictEqual(side['Members through other groups'],
    ['添油的弟弟 | 角色 · through 守燈的位置', '點燈的姊姊 | 角色 · through 守燈的位置']);
  deepStrictEqual(side.Relationships, [
    '敵視 ↔ 霧稅關 | applies to the members · 霧稅關與夜航隊互相敵視',
    '追查 ← 霧稅關 | applies to the members · 霧稅關追查夜航隊',
    '隊員 ← 收繩人 (隊員) | since 第一次夜航 · until 沉燈之夜 · 收繩人待過夜航隊',
  ].sort());
  await open(CUSTOMS);
  strictEqual((await readSide()).Relationships!.length, 5);

  // Members list what they take over, with the other group in one line that opens.
  await open(BOY);
  deepStrictEqual((await readSide())['Relationships of its groups'], [
    '敵視 ↔ 霧稅關 | through 夜航隊 · 敵對程度 10 (0 to 100) · 霧稅關與夜航隊互相敵視',
    '追查 ← 霧稅關 | through 夜航隊 · 霧稅關追查夜航隊',
  ].sort());
  const taken = await findSide('Relationships of its groups', '敵視');
  strictEqual(related.getTreeItem(taken).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
  deepStrictEqual((await related.getChildren(taken)).map((item) => related.getTreeItem(item).label).sort(),
    ['數客人的人', '查夜人'].sort());
  await open(HELM);
  const helm = await readSide();
  ok(helm.Relationships!.includes(
    '敵視 → 霧稅關 | replaces "霧稅關與夜航隊互相敵視" · 掌舵人敵視霧稅關'), helm.Relationships!.join('\n'));
  ok(helm.Values!.some((row: string) => row.startsWith('敵對程度 100 → 霧稅關')), helm.Values!.join('\n'));
  related.setCategory('affection');
  const filtered = await readSide();
  deepStrictEqual([filtered.Relationships, filtered['Relationships of its groups']],
    [['戀人 ↔ 點燈的姊姊 | 掌舵人與點燈的姊姊'], undefined]);
  related.setCategory();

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
  const hunt = await open(HUNT);
  const source = hunt.document.getText();
  const words = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', hunt.document.uri,
    hunt.document.positionAt(source.indexOf('applies_to_members: ') + 20));
  deepStrictEqual(words.items.slice(0, 3).map(({ label }) => (label as vscode.CompletionItemLabel).label),
    ['from', 'to', 'both']);

  // Groups with members are frames. Others at the end of a relation show their type.
  await open(CREW);
  await vscode.commands.executeCommand('worldbook.showRelationGraph');
  const crew = await until(async () => {
    const content = await graph.refresh();
    return content?.middle === CREW ? content : undefined;
  }, 'the group was not followed');
  deepStrictEqual(crew.cards.map(({ label, type }) => label + (type ? ' ' + type : '')).sort(),
    ['掌舵人', '收繩人', '數客人的人', '添油的弟弟', '霧稅關 群組', '點燈的姊姊'].sort());
  deepStrictEqual(crew.frames.map(({ label, type }) => label + ' ' + type), ['夜航隊 群組', '守燈的位置 群組']);
  deepStrictEqual([crew.lines.length, crew.layout!.spokes.length], [4, 0]);
  match(crew.summary, /^Characters: 5 · 群組: 1 · Lines: 4$/);
  // A folded group is a card, and tells whose relations its lines stand for.
  const folded = (await graph.fold(LAMP, true))!;
  const lamp = folded.cards.find(({ path }) => path === LAMP)!;
  deepStrictEqual([lamp.isFolded, lamp.tag, folded.frames.length], [true, '2 relations inside', 1]);
  const inner = folded.lines.find(({ isInner, text: words }) => isInner && words.includes('掌舵人'))!;
  deepStrictEqual((await graph.select({ line: inner.key }))!.details!.rows.map(({ text: words, note }) =>
    [words, note.split(' · ')[0]]), [['掌舵人 ↔ 點燈的姊姊, 戀人', 'Inside the group']]);
  strictEqual((await graph.fold(LAMP, false))!.frames.length, 2);
  strictEqual((await graph.select({ path: LAMP }))!.details!.title, '守燈的位置');
  const details = (await graph.select({ path: CUSTOMS }))!.details!;
  deepStrictEqual([details.title, details.rows.length, details.canCenter], ['霧稅關', 3, true]);
  // What a character takes over is listed, but not drawn.
  deepStrictEqual((await graph.select({ path: BOY }))!.details!.rows
    .map(({ text: words, note }) => words + ' | ' + note).sort(), [
    '添油的弟弟 ↔ 霧稅關, 敵視, 敵對程度 10 (0 to 100) | through 夜航隊 · 霧稅關與夜航隊互相敵視',
    '霧稅關 → 添油的弟弟, 追查 | through 夜航隊 · 霧稅關追查夜航隊',
  ].sort());
  const conflicts = (await graph.setCategory('conflict'))!;
  deepStrictEqual([conflicts.lines.length, conflicts.category, conflicts.categories.map(({ name }) => name)],
    [3, 'conflict', ['affection', 'conflict', 'cooperation', 'none']]);
  await graph.setCategory('');
  const line = crew.lines.find(({ text: words }) => words.includes('追查'))!;
  const pair = (await graph.select({ line: line.key }))!.details!;
  deepStrictEqual(pair.rows.map(({ text: words }) => words), [
    '霧稅關 → 夜航隊, 追查', '霧稅關 ↔ 夜航隊, 敵視', '夜航隊 ↔ 霧稅關, 敵對程度 10 (0 to 100)']);
  match((await graph.setMode('project'))!.summary,
    /^Characters: 3 · 群組: 2 · Lines: 5 · Characters without a line: 3$/);

  // A group inside itself is an error. The side view and the graph still work.
  const editor = await open(CREW);
  strictEqual(findCircle(CREW) ?? findCircle(LAMP), undefined);
  await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), 'organizations: [org_4qaa9i1n5hjh]\n'));
  const circle = await until(async () => findCircle(LAMP) ?? findCircle(CREW), 'the circle was not reported');
  strictEqual(circle.severity, vscode.DiagnosticSeverity.Error);
  match(circle.message, /^This group would belong to itself: .+ → .+ → /);
  strictEqual((await readSide())['Members through other groups']!.length, 2);
  await graph.setMode('follow');
  strictEqual((await graph.refresh())!.cards.length, 6);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until(async () => findCircle(LAMP) ?? findCircle(CREW) ? undefined : true, 'the circle stayed');

  // A configuration that cannot be used points to the wrong type.
  const config = vscode.Uri.file(join(root, '.worldbook/config.yaml'));
  const settings = (await vscode.workspace.openTextDocument(config)).getText();
  writeFileSync(config.fsPath, settings.replace('to: {target: character, also: [organization]}',
    'to: {target: character, also: [crew]}'));
  const problem = await until(async () => vscode.languages.getDiagnostics(config)[0], 'no problem was shown');
  match(problem.message, /names a type that is not declared/);
  strictEqual(problem.range.start.line, settings.split('\n').findIndex((row) => row.includes(' to: {')));
  writeFileSync(config.fsPath, settings);
  await until(async () => vscode.languages.getDiagnostics(config).length ? undefined : true, 'the problem stayed');

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
