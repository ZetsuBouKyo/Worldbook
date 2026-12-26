import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';
import type { GraphContent } from '../../src/editor/graph-page';

const KEEPER = 'notes/characters/chr_4k8wt3m6xq2d.md';
const SISTER = 'notes/characters/chr_8t4mq2d7xk5w.md';
const NORTH = 'notes/countries/cty_2m7xk4t9wq3d.md';
const GUILD = 'notes/organizations/org_5t9kw2x7md4q.md';
const CHAPTER = 'notes/chapters/chp_5d3kw7q2xm9t.md';
const DARK = 'notes/events/evt_6m2td8k4wx7q.md';
const TRUST = 'notes/relationships/rel_8k3mw6q4td7x.md';

const isGraph = ({ input }: vscode.Tab) =>
  input instanceof vscode.TabInputWebview && input.viewType.endsWith('worldbook.relationGraph');
const findTabs = () => vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).filter(isGraph);

/** Runs in the example with ten characters. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { graph } = await extension.activate();
  const open = (path: string) => vscode.window.showTextDocument(
    vscode.Uri.file(join(root, path)), { preview: false, viewColumn: vscode.ViewColumn.One });
  /** Newer updates replace older ones, so this asks until one is complete. */
  const until = async (check: (content: GraphContent) => boolean, message: string) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const content = await graph.refresh();
      if (content && check(content)) {
        return content;
      }
      ok(Date.now() < deadline, message);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const count = ({ cards, lines }: GraphContent) => [cards.length, lines.length];

  // Nothing is read while the graph is closed. Without a suitable file, it says what to open.
  strictEqual(await graph.refresh(), undefined);
  await vscode.commands.executeCommand('worldbook.showRelationGraph');
  const first = await until(({ notice }) => notice.startsWith('Open a character'), 'no hint was shown');
  deepStrictEqual([first.layout, first.mode], [undefined, 'follow']);
  await until(() => findTabs().length === 1, 'the graph has no tab');
  match(graph.page!, /default-src 'none'; style-src 'nonce-/);

  // The graph follows files that can be in the middle, and stays for others.
  await open(KEEPER);
  const keeper = await until(({ middle }) => middle === KEEPER, 'the character was not followed');
  deepStrictEqual([count(keeper), keeper.current, keeper.center], [[5, 5], KEEPER, '守燈人']);
  await open(NORTH);
  const north = await until(({ middle }) => middle === NORTH, 'the country was not followed');
  deepStrictEqual([count(north), north.cards[0]!.type, north.layout!.spokes.length], [[5, 4], '國度', 4]);
  await open(TRUST);
  strictEqual((await graph.refresh())!.middle, NORTH);
  await open(CHAPTER);
  deepStrictEqual(count(await until(({ middle }) => middle === CHAPTER, 'the chapter was not followed')), [5, 3]);

  // Unsaved changes show at once.
  const editor = await open(TRUST);
  const end = editor.document.getText().indexOf('to: chr_');
  const [start, stop] = [end, end + 'to: chr_9m5tk7w3dx6q'.length].map((at) => editor.document.positionAt(at));
  await editor.edit((edit) => edit.replace(new vscode.Range(start!, stop!), 'to: '));
  const broken = await until((content) => content.broken.length === 1, 'the broken relation was not listed');
  deepStrictEqual([broken.broken[0]!.path, broken.broken[0]!.note], [TRUST, 'One end is not filled in']);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until((content) => !content.broken.length, 'the relation did not come back');

  // A chosen middle stays when another file is opened.
  const guild = (await graph.setCenter(GUILD))!;
  deepStrictEqual([guild.mode, guild.center, count(guild)], ['entry', '燈塔會', [3, 3]]);
  // A group in the middle is a frame around its members, and no card.
  deepStrictEqual([guild.frames.map(({ label }) => label), guild.layout!.frames.length], [['燈塔會'], 1]);
  await open(SISTER);
  const kept = await until(({ mode }) => mode === 'entry', 'the middle did not stay');
  deepStrictEqual([kept.middle, kept.current], [GUILD, '']);
  deepStrictEqual(count((await graph.setOptions({ isWide: true }))!), [5, 5]);
  await graph.setOptions({ isWide: false });
  // An entry that cannot be in the middle changes nothing.
  strictEqual((await graph.setCenter(TRUST))!.middle, GUILD);

  // Going back shows the earlier middles, although another file is open.
  const show = ({ mode, middle, canGoBack, canGoForward }: GraphContent) =>
    [mode, middle, canGoBack, canGoForward];
  deepStrictEqual(show(await until(() => true, 'the graph is closed')), ['entry', GUILD, true, false]);
  deepStrictEqual(show((await graph.go(-1))!), ['follow', CHAPTER, true, true]);
  deepStrictEqual(show((await graph.go(-1))!), ['follow', NORTH, true, true]);
  await vscode.commands.executeCommand('worldbook.graphBack');
  deepStrictEqual(show(await until(() => true, 'the graph is closed')), ['follow', KEEPER, false, true]);
  strictEqual((await graph.go(-1))!.middle, KEEPER);
  for (const path of [NORTH, CHAPTER, GUILD]) {
    await vscode.commands.executeCommand('worldbook.graphForward');
    strictEqual((await until(() => true, 'the graph is closed')).middle, path);
  }
  // A new middle replaces those that were gone back from, and opening a file is followed again.
  await graph.go(-1);
  await open(KEEPER);
  const again = await until(({ middle }) => middle === KEEPER, 'the graph did not follow after going back');
  deepStrictEqual(show(again), ['follow', KEEPER, true, false]);
  strictEqual((await graph.go(-1))!.middle, CHAPTER);
  await open(SISTER);
  await until(({ middle }) => middle === SISTER, 'the graph did not follow after going back');

  const whole = (await graph.setMode('project'))!;
  deepStrictEqual([count(whole), whole.middle, whole.current], [[9, 10], '', SISTER]);
  // The other arrangement and frames keep what is drawn.
  const force = (await graph.setOptions({ arrangement: 'force', hasFrames: true }))!;
  deepStrictEqual([count(force), force.arrangement, force.frames.length], [[9, 10], 'force', 2]);
  ok(JSON.stringify(force.layout) !== JSON.stringify(whole.layout));
  await graph.setOptions({ arrangement: 'rings', hasFrames: false });
  strictEqual((await graph.go(-1))!.middle, SISTER);
  deepStrictEqual(show((await graph.go(1))!), ['project', '', true, false]);
  match(whole.summary, /^Characters: 9 · Lines: 10 · Characters without a line: 1$/);

  // Details follow the selection, and name the state at the story position.
  await open(KEEPER);
  await graph.setMode('follow');
  const dark = await until(({ middle }) => middle === KEEPER, 'the graph did not follow again');
  const line = dark.lines.find(({ text }) => text.includes('老會長') && text.includes('守燈人'))!;
  const at = (await graph.setPosition(DARK))!;
  deepStrictEqual([at.position, count(at)], ['北礁熄燈', [4, 4]]);
  match(at.summary, /Hidden because they do not hold at the story position: 1$/);
  strictEqual(at.lines.find(({ text }) => text.includes('老友'))!.style, 'dashed');
  const details = (await graph.select({ line: line.key }))!.details!;
  deepStrictEqual(details.rows.map(({ text, note }) => [text, note.split(' · ')[0]]), [
    ['守燈人 → 老會長, 質疑', 'In force'], ['守燈人 → 老會長, 信任', 'In force, ends here'],
    ['老會長 → 守燈人, 隱瞞', 'In force'],
  ]);
  strictEqual((await graph.setOptions({ showsAll: true }))!.lines.length, 5);
  await graph.setOptions({ showsAll: false });
  strictEqual((await graph.setPosition(TRUST))!.position, '');
  const sister = (await graph.select({
    line: dark.lines.find(({ text }) => text.includes('感激'))!.key }))!.details!;
  ok(sister.rows.some(({ text }) => text === '守燈人 → 掌舵的姊姊, 好感度 75 (0 to 100)'));

  // Only listed entries can be opened, in the column of the author.
  await graph.openEntry('../outside.md');
  await graph.openEntry(TRUST);
  ok(vscode.window.activeTextEditor!.document.uri.path.endsWith(KEEPER));
  await graph.select({ line: line.key });
  await graph.openEntry(TRUST);
  const active = vscode.window.activeTextEditor!;
  ok(active.document.uri.path.endsWith(TRUST));
  deepStrictEqual([active.viewColumn, active.selection.active.line], [vscode.ViewColumn.One, 1]);

  // Mistakes in a file keep the choices, and deleting the file drops them.
  await graph.setCenter(GUILD);
  await graph.setPosition(DARK);
  const restore = [GUILD, DARK].map((path) => [join(root, path), readFileSync(join(root, path), 'utf8')] as const);
  writeFileSync(restore[0]![0], '---\nid: [\n---\n');
  await until(({ notice }) => notice.startsWith('Worldbook cannot read the middle'), 'the mistake was not reported');
  writeFileSync(...restore[0]!);
  await until(({ middle }) => middle === GUILD, 'the middle did not come back');
  restore.forEach(([path]) => rmSync(path));
  const dropped = await until(({ mode, position }) => mode === 'follow' && !position, 'the choices were not dropped');
  match(dropped.message, /no longer exists/);
  // Deleted entries are skipped.
  strictEqual((await graph.go(-1))!.middle === GUILD, false);
  strictEqual((await graph.setMode('follow'))!.message, '');
  restore.forEach(([path, text]) => writeFileSync(path, text));

  // The command shows the open panel again instead of adding another.
  await vscode.commands.executeCommand('worldbook.showRelationGraph');
  strictEqual(findTabs().length, 1);
  await vscode.window.tabGroups.close(findTabs());
  strictEqual(await graph.refresh(), undefined);
  ok(vscode.workspace.textDocuments.every(({ isDirty }) => !isDirty));

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
