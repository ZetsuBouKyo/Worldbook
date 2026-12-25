import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';
import type { StoryNode, StoryView } from '../../src/editor/story-view';

const CHAPTERS = 'notes/chapters/';
const FINALE = CHAPTERS + 'chp_4w6mk9x3tq7d.md';
const SECOND_FOG = CHAPTERS + 'chp_7x4kq9t3dw8m.md';
const FALL = 'notes/events/evt_9m4xw7k2tq5d.md';

async function read(view: StoryView, node?: StoryNode): Promise<unknown[]> {
  return Promise.all((await view.getChildren(node)).map(async (child) => {
    const { label, description } = view.getTreeItem(child);
    const text = [label, description].filter(Boolean).join(' | ');
    const children = await read(view, child);
    return children.length ? [text, children] : text;
  }));
}

async function until(check: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100 && !check(); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  ok(check(), message);
}

/** Runs in the example whose chapters can be read in several orders. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { story, impact, background } = await extension.activate();
  const open = (path: string) => vscode.window.showTextDocument(
    vscode.Uri.file(join(root, path)), { preview: false });
  const problems = (path: string) => vscode.languages.getDiagnostics(vscode.Uri.file(join(root, path)))
    .map(({ code, severity }) => [code, severity]);

  await open(SECOND_FOG);
  deepStrictEqual(await read(story), [
    ['Scenes, in reading order (1)', ['同一場霧 | 霧再次升起']],
    'Also needed to unlock: 持有霧港的船牌',
    ['Before this chapter, in 霧港 (3)', [
      ['Certainly read (2)', ['起霧的碼頭 | 篇章', '失憶的船員 | 篇章']],
      ['Maybe read (1)', ['燈塔的名單 | 篇章']],
      ['Not read yet (1)', ['兩座港口 | 篇章']],
    ]],
    ['Order not decided (4)', ['燈塔的名單', '兩座港口', '起霧的碼頭', '失憶的船員']],
  ]);

  // Opening a scene leads to its heading in the text.
  await open(FALL);
  const groups = await story.getChildren();
  const [shownIn] = await story.getChildren(groups.find((node) =>
    node.kind === 'group' && node.label.startsWith('Shown in scenes'))!);
  const item = story.getTreeItem(shownIn!);
  strictEqual(item.description, '燈塔的名單 · Only mentioned');
  await vscode.commands.executeCommand(item.command!.command, ...item.command!.arguments!);
  const shown = vscode.window.activeTextEditor!;
  strictEqual(shown.document.lineAt(shown.selection.active).text, '## 名單');

  // The list of effects names the scene, not only the chapter.
  await open(FALL);
  await vscode.commands.executeCommand('worldbook.showImpact');
  const [direct] = await impact.getChildren();
  const labels = (await impact.getChildren(direct)).map((node) =>
    String(impact.getTreeItem(node).description));
  ok(labels.some((label) => label.includes('scenes.events · 落海')), labels.join());

  // The position is an event and a side. Changing the side keeps the event.
  const folder = vscode.workspace.workspaceFolders![0]!;
  const choose = async (steps: number[]) => {
    let isDone = false;
    const result = vscode.commands.executeCommand('worldbook.contextPosition');
    void result.then(() => { isDone = true; }, () => { isDone = true; });
    for (const step of steps) {
      await new Promise((done) => setTimeout(done, 700));
      for (let move = 0; move < step; move++) {
        await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
      }
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    }
    await until(() => isDone, 'the position was not chosen');
  };
  const place = () => {
    const { position, positionSide } = background.getTask(folder);
    return [position && position.slice(0, 3), positionSide];
  };
  const describePosition = async () => (await background.getChildren()).flatMap((node) =>
    node.kind === 'setting' && node.command === 'worldbook.contextPosition' ? [node.value] : []);
  // The background follows the editor after a short delay.
  await open(FALL);
  for (let attempt = 0; attempt < 50 && !await background.getSnapshot(); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  await choose([0, 0]);
  strictEqual(place()[1], 'at');
  ok(['chp', 'evt'].includes(place()[0]!));
  const { position: chosen } = background.getTask(folder);
  await choose([1, 1]);
  deepStrictEqual([background.getTask(folder).position, place()[1]], [chosen, 'before']);
  ok((await describePosition())[0]!.endsWith(' · Before'));
  await choose([2]);
  deepStrictEqual(place(), [undefined, undefined]);

  // Problems follow unsaved text, and disappear once it is undone.
  const editor = await open(FINALE);
  deepStrictEqual(problems(FINALE), []);
  const before = editor.document.getText();
  const replace = async (text: string) => {
    const { document } = editor;
    await editor.edit((edit) => edit.replace(
      new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text));
  };
  await replace(before.replace(', chp_7x4kq9t3dw8m', ''));
  await until(() => problems(FINALE).length > 0, 'no problem was reported');
  deepStrictEqual(problems(FINALE), [['requirement-uncertain', vscode.DiagnosticSeverity.Warning]]);
  deepStrictEqual((await read(story))[1], ['Must be known before (1)', [
    ['Readers may not know: 船員落海', ['落海 | 起霧的碼頭 · Maybe read']],
  ]]);
  await replace(before);
  await until(() => !problems(FINALE).length, 'the problem stayed');

  // IDs in scenes are completed by the type of their field.
  await replace(before.replace('reveals: [', 'events: []\n    reveals: ['));
  const { document } = editor;
  const position = document.positionAt(document.getText().indexOf('events: []') + 'events: ['.length);
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', document.uri, position);
  const texts = list.items.map(({ insertText }) => insertText);
  ok(texts.includes('evt_9m4xw7k2tq5d') && !texts.includes('fct_8t3dw5m9kq2x'), texts.join());
  await vscode.commands.executeCommand('workbench.action.files.revert');

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
