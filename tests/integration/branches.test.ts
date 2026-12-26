import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { StoryNode } from '../../src/editor/story-view';
import type { WorldbookViews } from '../../src/extension';

const DIKE = 'notes/events/evt_vw5ctahmzu3p.md';
const RIVER = 'notes/events/evt_58o4mcx9pctw.md';
const FLOOD = 'notes/events/evt_p5n05f175lji.md';
const LIST = 'notes/events/evt_nrbmfiikv0a9.md';
const HERO = 'notes/characters/chr_noquq7dowcp4.md';

/** Runs in the example whose story divides twice and loops once. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { story, timeline, graph } = await extension.activate();
  const open = (path: string) => vscode.window.showTextDocument(
    vscode.Uri.file(join(root, path)), { preview: false, viewColumn: vscode.ViewColumn.One });
  const until = async <T>(read: () => Promise<T | undefined>, message: string): Promise<T> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const found = await read();
      if (found !== undefined) {
        return found;
      }
      ok(Date.now() < deadline, message);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const problems = () => vscode.languages.getDiagnostics()
    .flatMap(([, list]) => list).filter(({ source }) => source === 'Worldbook');

  // The side view tells what cannot happen together with the open event.
  await open(DIKE);
  const label = (node: StoryNode) => story.getTreeItem(node).label as string;
  const groups = await until(async () => {
    const nodes = await story.getChildren();
    return nodes.some((node) => label(node).startsWith('Only happens')) ? nodes : undefined;
  }, 'the other line was not listed');
  const list = async (start: string) => (await Promise.all(groups
    .filter((node) => label(node).startsWith(start)).map((node) => story.getChildren(node))))
    .flat().map(label).sort();
  deepStrictEqual(await list('Only happens in other lines'), ['划進水路']);
  deepStrictEqual(await list('May happen later'), ['上船離開', '接下渡口'].sort());

  await vscode.commands.executeCommand('worldbook.showTimeline');
  const shown = await until(async () => {
    const content = await timeline.refresh();
    return content?.current === DIKE ? content : undefined;
  }, 'the event was not marked');
  deepStrictEqual([shown.excluded, shown.possible.length, shown.undecided], [[RIVER], 2, []]);
  const [section] = shown.sections;
  match(section!.hint, /Dashed lines.*Dotted lines/);
  strictEqual(section!.cards.find(({ path }) => path === LIST)!.detail.split(' · ')[0], 'Start of the loop');
  deepStrictEqual(section!.layout!.loops.map(({ to }) => to), [LIST]);

  // The graph hides the relations of the line that was not taken.
  await open(HERO);
  await vscode.commands.executeCommand('worldbook.showRelationGraph');
  await until(async () => (await graph.refresh())?.middle === HERO || undefined, 'the character was not followed');
  const at = async (path: string) => (await graph.setPosition(path))!.lines.map(({ text }) => text).join('\n');
  const [dike, river, flood] = [await at(DIKE), await at(RIVER), await at(FLOOD)];
  ok(dike.includes('結盟') && !dike.includes('虧欠'), dike);
  ok(river.includes('虧欠') && !river.includes('結盟'), river);
  strictEqual(flood, '');
  await graph.setOptions({ showsAll: true });
  const all = (await graph.setPosition(FLOOD))!;
  const line = all.lines.find(({ text }) => text.includes('結盟'))!;
  strictEqual(line.style, 'faint');
  const rows = (await graph.select({ line: line.key }))!.details!.rows;
  ok(rows.every(({ note }) => note.startsWith('May happen')), JSON.stringify(rows));

  // Without its start, the loop is an error that says where it can begin.
  const editor = await open(LIST);
  strictEqual(problems().length, 0);
  const row = [...Array(editor.document.lineCount).keys()]
    .find((number) => editor.document.lineAt(number).text.startsWith('loop_start'))!;
  await editor.edit((edit) => edit.delete(editor.document.lineAt(row).rangeIncludingLineBreak));
  const [problem] = await until(async () => problems().length ? problems() : undefined, 'no error was shown');
  match(problem!.message, /add "loop_start: true" to "名冊出現"/);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until(async () => problems().length ? undefined : true, 'the error stayed');

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
