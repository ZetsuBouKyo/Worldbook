import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';
import type { ReviewPrompts } from '../../src/editor/proposal-review';

const ACTOR = 'chr_7km2x9qp4n8h';
const MASTER = 'chr_j2m6k8q3d9vw';
const EVENT = 'evt_n7d4k2q9w3xp';

interface Tree<T> {
  getChildren(node?: T): Promise<T[]>;
  getTreeItem(node: T): vscode.TreeItem;
}

/** Reads a view as nested labels, down to the given number of levels. */
async function read<T>(view: Tree<T>, node?: T, levels = 2): Promise<unknown[]> {
  return Promise.all((await view.getChildren(node)).map(async (child) => {
    const { label, description } = view.getTreeItem(child);
    const children = levels > 1 ? await read(view, child, levels - 1) : [];
    const text = [label, description].filter(Boolean).join(' | ');
    return children.length ? [text, children] : text;
  }));
}

/** The view follows the active file with a delay, so name the project instead. */
function getSnapshot({ background }: WorldbookViews) {
  return background.getSnapshot(vscode.workspace.workspaceFolders![0]!);
}

/** Without focus, VS Code may neither switch files nor undo. That says nothing about Worldbook. */
function explainFocus(problem: string): string {
  return problem + (vscode.window.state.focused ? '' :
    ' The test window has no focus. Leave the computer alone and run this test again.');
}

/** Opens a file and makes sure that it really came to the front. */
async function show(
  target: vscode.Uri | vscode.TextDocument, options: vscode.TextDocumentShowOptions = {},
): Promise<vscode.TextEditor> {
  const document = 'uri' in target ? target : await vscode.workspace.openTextDocument(target);
  for (let attempt = 0; attempt < 30; attempt++) {
    const editor = await vscode.window.showTextDocument(document, { preview: false, ...options });
    if (vscode.window.activeTextEditor?.document === document) {
      return editor;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(explainFocus('The editor did not switch to ' + document.uri.path + '.'));
}

async function open(root: string, path: string): Promise<vscode.TextEditor> {
  return show(vscode.Uri.file(join(root, path)));
}

/** Undoes changes until the document has its earlier text again. */
async function undoTo(document: vscode.TextDocument, text: string): Promise<void> {
  for (let attempt = 0; attempt < 50 && document.getText() !== text; attempt++) {
    await show(document, { viewColumn: vscode.ViewColumn.One });
    await vscode.commands.executeCommand('undo');
    await new Promise((done) => setTimeout(done, 100));
  }
  strictEqual(document.getText(), text, explainFocus('The change was not undone.'));
}

async function checkRelations(root: string, { related }: WorldbookViews): Promise<void> {
  await open(root, 'notes/content/characters/' + ACTOR + '.md');
  const [group] = await read(related) as [string, string[]][];
  deepStrictEqual(group, ['Relationships', ['信任 → 港務長 | 送信人對港務長的信任']]);
  await open(root, 'notes/content/characters/' + MASTER + '.md');
  const [other] = await read(related) as [string, string[]][];
  deepStrictEqual(other, ['Relationships', ['信任 ← 送信人 | 送信人對港務長的信任']]);
}

async function checkImpact(root: string, views: WorldbookViews): Promise<void> {
  const { impact } = views;
  strictEqual((await impact.getChildren()).length, 0);
  await open(root, 'notes/content/characters/' + ACTOR + '.md');
  await vscode.commands.executeCommand('worldbook.showImpact');
  const settings = vscode.workspace.getConfiguration('worldbook');
  const labels = async () => (await read(impact, undefined, 1)) as string[];
  strictEqual((await labels()).some((label) => label.startsWith('Direct references (')), true);
  strictEqual((await labels()).some((label) => label.startsWith('Indirect, layer 2 (')), true);
  const listBackground = async () =>
    (await getSnapshot(views))!.result.items.map(({ entry }) => entry.id);
  // The background follows the editor after a short delay, and still shows the previous file.
  views.background.settle();
  for (let attempt = 0; attempt < 50 && !(await listBackground()).length; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  const before = await listBackground();
  ok(before.length);

  // The setting is the default, and the list can differ from it for the moment.
  await settings.update('impact.depth', 1, vscode.ConfigurationTarget.Workspace);
  strictEqual((await labels()).some((label) => label.startsWith('Indirect')), false);
  const groups = await impact.getChildren();
  const direct = groups.find((node) => node.kind === 'group' && node.label.startsWith('Direct'))!;
  const items = await impact.getChildren(direct);
  const more = items.find((node) => /\d more/.test(String(impact.getTreeItem(node).description)));
  ok(more, JSON.stringify(await read(impact)));
  strictEqual((await impact.getChildren(more)).some((node) => node.kind === 'item'), true);
  await vscode.commands.executeCommand('worldbook.impactDepth', 0);
  strictEqual(impact.getDepth(), Infinity);
  strictEqual((await labels()).some((label) => label.startsWith('Indirect')), true);
  strictEqual(vscode.workspace.getConfiguration('worldbook').get('impact.depth'), 1);
  impact.setDepth(undefined);
  await settings.update('impact.depth', undefined, vscode.ConfigurationTarget.Workspace);
  strictEqual(impact.getDepth(), 2);
  deepStrictEqual(
    (await getSnapshot(views))!.result.items.map(({ entry }) => entry.id), before);

  // Opening an item leads to the place of the reference, and the list stays on the same entry.
  const { command } = impact.getTreeItem(items[0]!);
  await vscode.commands.executeCommand(command!.command, ...command!.arguments!);
  const editor = vscode.window.activeTextEditor!;
  ok(editor.selection.active.line > 0);
  strictEqual(editor.document.lineAt(editor.selection.active).text.includes(ACTOR), true);
  strictEqual((await labels()).some((label) => label.startsWith('Direct references (')), true);

  // The fixture does not mark participants, so only the record counts.
  const event = await open(root, 'notes/lore/events/' + EVENT + '.md');
  const original = event.document.getText();
  await event.edit((edit) => edit.insert(new vscode.Position(1, 0),
    `known_by: [{who: ${MASTER}, as: mistaken, strength: 80, since: ${EVENT}, belief: 以為沒事}]\n`));
  await vscode.commands.executeCommand('worldbook.showImpact');
  const expected = '港務長 | Recorded · Mistaken 80 · since 燈塔熄滅';
  const knowledge = async () => (await read(impact) as (string | [string, string[]])[])
    .find(([label]) => label === 'What characters know (1)')?.[1];
  for (let attempt = 0; attempt < 50 && !(await knowledge()); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  deepStrictEqual(await knowledge(), [expected]);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider',
    event.document.uri, event.document.positionAt(event.document.getText().indexOf(MASTER) + 2));
  ok(hovers.length);

  // The background hands over the belief alone, and says so among the pins.
  const { background } = views;
  const folder = vscode.workspace.workspaceFolders![0]!;
  background.settle();
  const task = background.getTask(folder);
  await background.setTask(folder, { ...task, viewpoint: MASTER, pinned: [EVENT] });
  const group = (await read(background)).find((node) =>
    Array.isArray(node) && node[0] === 'Pinned by you') as
    [string, string[]];
  strictEqual(group[1].length, 1);
  match(group[1][0]!, /^燈塔熄滅 \| P1 · about \d+ tokens · Only what the character believes, without the entry · Pinned by you$/);
  // The text of the messenger names the event, so wait until the view has left that file.
  const render = () => background.provideTextDocumentContent(background.getPreviewUri(folder));
  for (let attempt = 0; attempt < 50 && (await render()).includes('燈塔熄滅'); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  const preview = await render();
  match(preview, /港務長誤信（80／100，.+）：以為沒事/);
  strictEqual(preview.includes('燈塔熄滅'), false, preview);
  await background.setTask(folder, task);
  await undoTo(event.document, original);
  strictEqual(event.document.isDirty, false);
}

async function checkRename(root: string, { impact }: WorldbookViews): Promise<void> {
  const path = 'notes/content/characters/' + MASTER + '.md';
  const { document } = await open(root, path);
  const before = document.getText();
  strictEqual(await vscode.commands.executeCommand('worldbook.renameEntry',
    { name: '燈塔長', isTemporary: false, keepsFormerName: true }), true);
  const after = document.getText();
  match(after, /name_zh_tw: 燈塔長/);
  match(after, /former_names: \[港務長\]/);
  match(after, /name_status: confirmed/);
  strictEqual(document.isDirty, true);
  strictEqual(readFileSync(document.uri.fsPath, 'utf8'), before);
  strictEqual(after.split('---')[2], before.split('---')[2]);
  const [group] = await impact.getChildren();
  strictEqual(impact.getTreeItem(group!).label?.toString().startsWith('Still says "港務長" ('), true);
  const mentions = await impact.getChildren(group);
  const texts = mentions.map((node) => impact.getTreeItem(node));
  ok(texts.some(({ description }) => String(description).endsWith('Heading')));
  ok(texts.some(({ label, description }) =>
    String(label).includes('港務長遞來') && String(description) === '燈塔熄滅 · Text'));
  await undoTo(document, before);
  await document.save();}

/** Moves a file as well, so the path of the document changes. */
async function checkTypeChange(root: string, views: WorldbookViews): Promise<void> {
  const from = 'notes/lore/events/' + EVENT + '.md';
  const to = 'notes/lore/facts/' + EVENT + '.md';
  const change = (request: { type: string; isMoved?: boolean }) =>
    vscode.commands.executeCommand<boolean>('worldbook.changeEntryType', request);
  const { impact } = views;
  // The entry links to a file beside it, which the move leaves behind.
  const original = readFileSync(join(root, from), 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const source = original + eol + '[同夜](beside.md)' + eol;
  writeFileSync(join(root, from), source);
  const linking = join(root, 'notes/content/characters/linking.md');
  const link = () => writeFileSync(linking, '---\nid: chr_linking\ntype: character\nname_zh_tw: 守燈人\n---\n[燈塔](../../lore/events/' +
    EVENT + '.md)\n');
  await open(root, from);
  for (let attempt = 0; attempt < 50 && !(await vscode.commands.executeCommand<boolean>(
    'worldbook.showImpact').then(() => read(impact))).length; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }

  // A file in the way stops the change, whatever it holds.
  await open(root, from);
  writeFileSync(join(root, to), 'keep');
  strictEqual(await change({ type: 'fact', isMoved: true }), false);
  strictEqual(await change({ type: 'fact' }), false);
  strictEqual(readFileSync(join(root, to), 'utf8'), 'keep');
  rmSync(join(root, to));
  strictEqual(await change({ type: 'no-such-type', isMoved: true }), false);
  strictEqual(readFileSync(join(root, from), 'utf8'), source);

  // The list waits for the author. Its first item changes the type and moves the file.
  let isDone = false;
  const result = change({ type: 'fact' });
  void result.then(() => { isDone = true; });
  await new Promise((done) => setTimeout(done, 1000));
  strictEqual(isDone, false);
  // A link that another file gets in the meantime counts as well.
  link();
  const isIndexed = async () =>
    (await getSnapshot(views))?.index.entriesById.has('chr_linking') === true;
  for (let attempt = 0; attempt < 50 && !await isIndexed(); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  ok(await isIndexed());
  ok(existsSync(join(root, from)) && !existsSync(join(root, to)));
  for (let attempt = 0; attempt < 40 && !isDone; attempt++) {
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await new Promise((done) => setTimeout(done, 100));
  }
  strictEqual(await result, true);
  ok(!existsSync(join(root, from)) && existsSync(join(root, to)));
  const moved = await open(root, to);
  strictEqual(moved.document.getText(), source.replace('type: event', 'type: fact'));
  strictEqual(moved.document.isDirty, true);
  const [group] = await read(impact) as [string, string[]][];
  strictEqual(group![0], 'Links by path to correct (2)');
  match(group![1][0]!, /\| 守燈人 · Line 6$/);
  match(group![1][1]!, /^\[同夜\]\(beside\.md\) \| 燈塔熄滅 · Line \d+$/);
  // The link in the entry itself leads to the new place of its file.
  const [, own] = await impact.getChildren((await impact.getChildren())[0]);
  ok(String(impact.getTreeItem(own!).tooltip).endsWith('\n' + to));
  await moved.document.save();

  // Changing back restores the file. Leaving it in place changes the type alone.
  strictEqual(await change({ type: 'event', isMoved: true }), true);
  const back = await open(root, from);
  strictEqual(back.document.getText(), source);
  await back.document.save();
  ok(!existsSync(join(root, to)));
  strictEqual(await change({ type: 'fact', isMoved: false }), true);
  ok(existsSync(join(root, from)) && !existsSync(join(root, to)));
  match(back.document.getText(), /^type: fact$/m);
  strictEqual(await change({ type: 'event', isMoved: false }), true);
  await back.document.save();
  strictEqual(readFileSync(join(root, from), 'utf8'), source);
  rmSync(linking);
  // VS Code may still be reading the saved file, so the editor puts back the text.
  const { document } = await show(back.document);
  const restore = new vscode.WorkspaceEdit();
  restore.replace(document.uri,
    new vscode.Range(0, 0, document.lineCount, 0), original);
  strictEqual(await vscode.workspace.applyEdit(restore), true);
  strictEqual(await document.save(), true);
  strictEqual(readFileSync(join(root, from), 'utf8'), original);
}

async function checkFilter(root: string): Promise<void> {
  await vscode.workspace.getConfiguration('workbench.quickOpen')
    .update('closeOnFocusLost', false, vscode.ConfigurationTarget.Global);
  await open(root, 'notes/content/characters/' + ACTOR + '.md');
  let isDone = false;
  const result = vscode.commands.executeCommand<{ id: string }>(
    'worldbook.filterEntries', { types: ['event'], refersTo: ACTOR });
  void result.then(() => { isDone = true; });
  for (let attempt = 0; attempt < 40 && !isDone; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
  }
  strictEqual((await result)?.id, EVENT);
}

async function checkReview(root: string, views: WorldbookViews): Promise<void> {
  const { background, proposals, review } = views;
  const folder = vscode.workspace.workspaceFolders![0]!;
  background.settle();
  await background.setTask(folder, { ...background.getTask(folder), pinned: [EVENT] });
  const reply = '守夜人記下每晚的燈。\n\n燈塔熄滅前，守夜人已經離開。\n\n也許信是假的。';
  const path = (await vscode.commands.executeCommand<string>('worldbook.saveProposal', reply))!;
  const uri = vscode.Uri.file(path);
  match(readFileSync(path, 'utf8'), new RegExp('sources:[^]*' + EVENT + ': sha256-'));
  const mark = async (text: string, request: Parameters<typeof review.mark>[0]) => {
    const editor = await show(uri);
    const start = editor.document.getText().lastIndexOf(text);
    editor.selection = new vscode.Selection(
      editor.document.positionAt(start), editor.document.positionAt(start + text.length));
    strictEqual(await review.mark(request), true);
  };
  await mark('守夜人記下每晚的燈。', { kind: 'new', name: '守夜人' });
  await mark('燈塔熄滅前，守夜人已經離開。', { kind: 'change', target: EVENT });
  await mark('也許信是假的。', { kind: 'assumption' });
  const [file, ...rest] = await proposals.getChildren();
  deepStrictEqual(rest, [{ kind: 'save' }]);
  strictEqual(proposals.getTreeItem(rest[0]!).command?.command, 'worldbook.saveProposal');
  const items = async () => (await proposals.getChildren((await proposals.getChildren())[0]))
    .filter((node) => node.kind === 'item');
  strictEqual(proposals.getTreeItem(file!).description, 'To review · 3 of 3 not decided');
  const { command } = proposals.getTreeItem((await items())[1]!);
  await vscode.commands.executeCommand(command!.command, ...command!.arguments!);
  strictEqual(vscode.window.activeTextEditor!.document.getText(vscode.window.activeTextEditor!.selection),
    '燈塔熄滅前，守夜人已經離開。');

  const asked: string[] = [];
  const prompts = (answer: 'continue' | 'impact' | undefined): ReviewPrompts => ({
    warn: async (_, detail) => { asked.push(detail); return answer; },
    replaceDraft: async () => { throw new Error('The draft still exists.'); },
    chooseType: async () => 'character',
    chooseName: async (name) => name,
  });
  // The settled event has changed since the reply, and the passage needs an entry not adopted.
  const event = join(root, 'notes/lore/events', EVENT + '.md');
  const source = readFileSync(event, 'utf8');
  writeFileSync(event, source + '\n補充一句。\n');
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  strictEqual(await review.decide((await items())[1]!, 'adopted', prompts(undefined)), false);
  match(asked[0]!, /"燈塔熄滅" is settled, and \d+ entries/);
  match(asked[0]!, /has changed since/);
  match(asked[0]!, /not adopted: 守夜人/);
  strictEqual((await items())[1]!.item.decision, undefined);
  strictEqual(await review.decide((await items())[1]!, 'adopted', prompts('impact')), false);
  match(String(views.impact.getTreeItem((await views.impact.getChildren())[0]!).label), /^Direct/);

  strictEqual(await review.decide((await items())[0]!, 'adopted', prompts('continue')), true);
  const created = (await items())[0]!.item.entry!;
  const draft = readFileSync(join(root, 'notes/content/characters', created + '.md'), 'utf8');
  match(draft, /status: draft\r?\nname_zh_tw: 守夜人/);
  match(draft, /守夜人記下每晚的燈。/);
  // Deciding again does not create a second draft.
  strictEqual(await review.decide((await items())[0]!, 'adapted', prompts('continue')), true);
  strictEqual((await items())[0]!.item.entry, created);

  const present = readFileSync(event, 'utf8');
  strictEqual(await review.decide((await items())[1]!, 'adopted', prompts('continue')), true);
  strictEqual(readFileSync(event, 'utf8'), present);
  strictEqual(vscode.window.activeTextEditor!.document.uri.fsPath, vscode.Uri.file(event).fsPath);
  strictEqual((await items())[1]!.item.target_status, 'spec');

  const count = (await getSnapshot(views))!.index.entries.length;
  strictEqual(await review.decide((await items())[2]!, 'rejected', prompts(undefined)), true);
  strictEqual((await getSnapshot(views))!.index.entries.length, count);
  strictEqual(await review.finish({ kind: 'file', file: (await items())[0]!.file }, 'reviewed'), true);
  const saved = readFileSync(path, 'utf8');
  match(saved, /proposal_status: reviewed/);
  strictEqual(saved.trimEnd().endsWith(reply), true);
  strictEqual(proposals.getTreeItem((await proposals.getChildren())[0]!).description,
    'Reviewed · 0 of 3 not decided');

  // Deleting closes the file as well. The test leaves nothing in the recycle bin.
  await show(vscode.Uri.file(path));
  const node = { kind: 'file' as const, file: (await items())[0]!.file };
  strictEqual(await review.remove(node, async () => false, false), false);
  strictEqual(existsSync(path), true);
  strictEqual(await review.remove(node, async () => true, false), true);
  strictEqual(existsSync(path), false);
  strictEqual(vscode.window.tabGroups.all.some(({ tabs }) =>
    tabs.some(({ label }) => path.endsWith(label))), false);
  deepStrictEqual(await proposals.getChildren(), []);
  writeFileSync(event, source);
}

/** The steps of the guide for taking back an adopted passage. */
async function checkUndoneAdoption(root: string, { proposals, review }: WorldbookViews): Promise<void> {
  const path = (await vscode.commands.executeCommand<string>('worldbook.saveProposal', '燈會每年換一盞燈。'))!;
  const document = await vscode.workspace.openTextDocument(path);
  const editor = await show(document);
  const start = document.positionAt(document.getText().lastIndexOf('燈會'));
  editor.selection = new vscode.Selection(start, document.lineAt(start.line).range.end);
  strictEqual(await review.mark({ kind: 'new', name: '燈會' }), true);
  const before = document.getText();
  const asked: string[] = [];
  const adopt = async (answer?: 'create' | 'record', isSaved = true) => {
    const node = (await proposals.getChildren((await proposals.getChildren())[0]))
      .find((child) => child.kind === 'item')!;
    strictEqual(await review.decide(node, 'adopted', {
      warn: async () => 'continue', replaceDraft: async (id) => { asked.push(id); return answer; },
      chooseType: async () => 'character', chooseName: async (name) => name,
    }), isSaved);
    return /entry: (\S+)/.exec(readFileSync(path, 'utf8'))![1]!;
  };
  const fileOf = (id: string) => join(root, 'notes/content/characters', id + '.md');
  const first = await adopt();
  const draft = readFileSync(fileOf(first), 'utf8');
  await undoTo(document, before);
  strictEqual(await document.save(), true);
  // Undoing the decision never removes the draft, which may hold new text by now.
  strictEqual(readFileSync(fileOf(first), 'utf8'), draft);
  rmSync(fileOf(first));
  const second = await adopt();
  strictEqual(second === first, false);
  match(readFileSync(fileOf(second), 'utf8'), /燈會每年換一盞燈。/);
  strictEqual(existsSync(join(root, '.worldbook/used-ids', first)), true);
  deepStrictEqual(asked, []);

  // Without undoing the decision, a missing draft is only replaced when the author agrees.
  rmSync(fileOf(second));
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  const count = () => readdirSync(join(root, 'notes/content/characters')).length;
  const present = count();
  strictEqual(await adopt(undefined, false), second);
  strictEqual(await adopt('record'), second);
  strictEqual(count(), present);
  const third = await adopt('create');
  strictEqual(third === second, false);
  strictEqual(count(), present + 1);
  deepStrictEqual(asked, [second, second, second]);
  strictEqual(await adopt(), third);
  strictEqual(asked.length, 3);
}

/** The background belongs to the file in front, however quickly the author moves on. */
async function checkFollowing(root: string, { background, handoff }: WorldbookViews): Promise<void> {
  const write = (name: string, text: string) => {
    const path = join(root, 'notes', name + '.md');
    writeFileSync(path, text);
    return vscode.Uri.file(path);
  };
  const near = write('near', '港務長站在碼頭。\n');
  const far = write('far', '這一句沒有提到任何人。\n');
  const settle = () => new Promise((done) => setTimeout(done, 700));
  const count = async () => (await getSnapshot({ background } as WorldbookViews))!.result.items.length;
  const showIn = (uri: vscode.Uri, viewColumn = vscode.ViewColumn.One) =>
    show(uri, { viewColumn });
  const startFar = async () => {
    await showIn(far);
    await settle();
    strictEqual(await count(), 0);
  };

  const folder = vscode.workspace.workspaceFolders![0]!;
  await background.setTask(folder, { ...background.getTask(folder), pinned: [] });

  // Another window comes to the front before the file was read.
  await startFar();
  await show(near);
  await vscode.window.showTextDocument(
    await vscode.workspace.openTextDocument({ content: 'x', language: 'plaintext' }));
  await settle();
  ok(await count(), 'The file was skipped.');

  // The cursor of a file in the back moves, for example when text is inserted there.
  const back = await showIn(near, vscode.ViewColumn.Two);
  await startFar();
  back.selection = new vscode.Selection(0, 3, 0, 3);
  await settle();
  strictEqual(await count(), 0, 'The background follows a file in the back.');

  // Handing over right after a change of files.
  await show(near);
  const confirm = async () => true;
  strictEqual(await handoff.copy({
    confirm, chooseFolder: async () => undefined, includeImage: confirm,
  }), true, 'The previous file was handed over.');
  match(await vscode.env.clipboard.readText(), /港務長/);
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  rmSync(near.fsPath);
  rmSync(far.fsPath);
}

async function checkReplyFormat({ background }: WorldbookViews): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const preview = () => background.provideTextDocumentContent(background.getPreviewUri(folder));
  strictEqual((await preview()).includes('# 回覆格式'), false);
  const path = (await vscode.commands.executeCommand<string>('worldbook.openReplyFormat'))!;
  match(await preview(), /# 回覆格式\n\n請依下列四類/);
  writeFileSync(path, '<!-- 不附上 -->\n');
  strictEqual((await preview()).includes('# 回覆格式'), false);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<WorldbookViews>('ZetsuBouKyo.worldbook')!;
  const views = await extension.activate();
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  await checkRelations(root, views);
  await checkImpact(root, views);
  await checkRename(root, views);
  await checkTypeChange(root, views);
  await checkFilter(root);
  await checkReview(root, views);
  await checkFollowing(root, views);
  await checkReplyFormat(views);
  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
