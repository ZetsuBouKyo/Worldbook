import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import {
  existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { forgetProjectTasks } from '../../src/editor/context-view';
import type { WorldbookViews } from '../../src/extension';

const CHAPTER = 'notes/content/chapters/chp_6d2xr9t4vh8m.md';
const SELLER_ID = 'chr_5w8jm4r7hq2c';
const SELLER = 'notes/content/characters/' + SELLER_ID + '.md';
const MENDER = 'notes/content/characters/chr_9t3vk6p2ndx7.md';
const EVENT_ID = 'evt_3x7kd9m2vt6p';
const SECRET_ID = 'fct_2p9vt5x8md4k';

async function until(check: () => boolean | Promise<boolean>, message: string): Promise<void> {
  for (let attempt = 0; attempt < 80 && !await check(); attempt++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  ok(await check(), message);
}

/** Runs in the clock tower, whose chapter already has two tasks. */
export async function run(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const root = folder.uri.fsPath;
  const directory = join(root, '.worldbook/writing-tasks');
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { background, handoff } = await extension.activate();
  const uri = (path: string) => vscode.Uri.file(join(root, path));
  const open = async (path: string) => {
    const editor = await vscode.window.showTextDocument(uri(path), { preview: false });
    background.settle();
    return editor;
  };
  const files = () => readdirSync(directory).sort();
  const texts = () => files().map((file) => readFileSync(join(directory, file), 'utf8'));
  const snapshot = async () => (await background.getSnapshot())!;
  const current = async () => {
    const { slot } = await snapshot();
    return [slot!.file.currentPath, slot!.stored?.name];
  };
  const rows = async () => (await background.getChildren()).map((node) => {
    const { label, description } = background.getTreeItem(node);
    return [label, description].filter(Boolean).join(' | ');
  });
  const row = async (label: string) => (await rows()).find((text) => text.startsWith(label + ' | '));

  // The author closes nothing here, so a lost focus must not close the pickers either.
  await vscode.workspace.getConfiguration('workbench.quickOpen')
    .update('closeOnFocusLost', false, vscode.ConfigurationTarget.Global);
  const accept = async (command: string, moves = 0, ...args: unknown[]) => {
    let isDone = false;
    const result = vscode.commands.executeCommand<boolean>('worldbook.' + command, ...args);
    void result.then(() => { isDone = true; }, () => { isDone = true; });
    await new Promise((done) => setTimeout(done, 600));
    for (let move = 0; move < moves; move++) {
      await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
    }
    for (let attempt = 0; attempt < 30 && !isDone; attempt++) {
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      await new Promise((done) => setTimeout(done, 100));
    }
    ok(isDone, command);
    return result;
  };

  // The single task of earlier versions is cleared, and nothing else.
  const state = new Map<string, unknown>([['context:file:///a', { mode: 'new-chapter' }], ['other', 1]]);
  await forgetProjectTasks({
    keys: () => [...state.keys()],
    get: (key: string) => state.get(key) as never,
    update: async (key: string, value: unknown) => {
      strictEqual(value, undefined);
      state.delete(key);
    },
  });
  deepStrictEqual([...state.keys()], ['other']);

  // Each file shows its own tasks. Looking around writes nothing.
  const original = texts();
  strictEqual(original.length, 2);
  await open(CHAPTER);
  deepStrictEqual((await snapshot()).tasks.map(({ name }) => name).sort(),
    ['寫重逢', '檢查守夜的規矩'].sort());
  const [first, second] = (await snapshot()).tasks;
  deepStrictEqual(await current(), [CHAPTER, first!.name]);
  strictEqual(await row('Writing task'), 'Writing task | ' + first!.name + ' · 1 of 2');
  await accept('taskSwitch', 1);
  deepStrictEqual(await current(), [CHAPTER, second!.name]);
  const editor = await open(SELLER);
  deepStrictEqual(await current(), [SELLER, undefined]);
  deepStrictEqual([background.getTask(folder).instruction, background.getTask(folder).pinned], ['', []]);
  strictEqual(await row('Writing task'), 'Writing task | None yet. Your first change makes one.');
  editor.selection = new vscode.Selection(12, 0, 12, 0);
  await open(CHAPTER);
  // The choice of the author is still there.
  deepStrictEqual(await current(), [CHAPTER, second!.name]);
  deepStrictEqual(texts(), original);

  // Settings and saved replies are read on the side, so they never take over.
  await open('.worldbook/templates/character.md');
  await open('notes/proposals/20260105-203000.md');
  deepStrictEqual(await current(), [CHAPTER, second!.name]);

  // The first change makes one task, also when two follow each other at once.
  await open(SELLER);
  const slot = background.getSlot(folder)!;
  const plain = background.getTask(folder);
  await background.setTask(folder, plain, slot);
  strictEqual(files().length, 2);
  await Promise.all([
    background.setTask(folder, { ...plain, pinned: [EVENT_ID] }, slot),
    background.setTask(folder, { ...plain, pinned: [EVENT_ID], instruction: '寫她的童年。' }, slot),
  ]);
  strictEqual(files().length, 3);
  deepStrictEqual(await current(), [SELLER, 'Task 1']);
  const made = (await snapshot()).slot!.stored!;
  const path = join(directory, made.file);
  match(readFileSync(path, 'utf8'), new RegExp('^name: Task 1\\nentry: ' + SELLER_ID +
    '\\nmode: new-character\\ninstruction: 寫她的童年。\\npinned:\\n  - ' + EVENT_ID + '\\n$'));

  // A dialog that is still open belongs to the file it was opened for.
  const late = (await snapshot()).slot!;
  await open(CHAPTER);
  await background.setTask(folder, { ...made.task, instruction: '晚一點才填好。' }, late);
  match(readFileSync(path, 'utf8'), /晚一點才填好。/);
  strictEqual(background.getTask(folder).instruction, second!.task.instruction);

  // A change from another program, such as Git, shows up without a reload.
  await open(SELLER);
  writeFileSync(path, '# 備註\n' + readFileSync(path, 'utf8').replace('晚一點才填好。', '來自別處。'));
  await until(() => background.getTask(folder).instruction === '來自別處。', 'The file was not read again.');
  await background.setTask(folder, { ...background.getTask(folder), pinned: [] });
  match(readFileSync(path, 'utf8'), /^# 備註\n[^]*來自別處。\n$/);

  // A damaged file is shown and left alone.
  const broken = join(directory, 'broken.yaml');
  writeFileSync(broken, 'name: 壞掉\nentry: ' + SELLER_ID + '\nmode: new-character\ndepth: 很多\n');
  const warning = 'The writing task broken.yaml has a value in line 4 that cannot be used: depth';
  await until(async () => (await rows()).includes(warning), 'No warning was shown.');
  deepStrictEqual(await current(), [SELLER, 'Task 1']);
  rmSync(broken);
  await until(async () => !(await rows()).includes(warning), 'The warning stayed.');

  // Keeping a file: others can be opened, and the list says which one is in front.
  await vscode.commands.executeCommand('worldbook.contextFix');
  await open(MENDER);
  deepStrictEqual(await current(), [SELLER, 'Task 1']);
  ok((await row('File'))!.endsWith('賣燈人 · Kept while you open others'));
  strictEqual(await row('In the editor'), 'In the editor | 修鐘人 · choose to work on this file');
  await vscode.commands.executeCommand('worldbook.contextFix');
  deepStrictEqual(await current(), [MENDER, undefined]);
  strictEqual(await row('In the editor'), undefined);

  // An entry opened from the list does not take over, unless the author asks for it.
  await open(CHAPTER);
  const nodes = (await background.getChildren()).flatMap((node) =>
    node.kind === 'group' ? node.children : []);
  const node = nodes.find((item) => item.kind === 'entry' && item.item.entry.path !== CHAPTER)!;
  const { command } = background.getTreeItem(node);
  const target = command!.arguments![0] as vscode.Uri;
  await vscode.commands.executeCommand(command!.command, ...command!.arguments!);
  await until(() => vscode.window.activeTextEditor?.document.uri.toString() === target.toString(),
    'The entry was not opened.');
  await until(async () => await row('In the editor') !== undefined, 'The file in front is not named.');
  vscode.window.activeTextEditor!.selection = new vscode.Selection(1, 0, 1, 0);
  await new Promise((done) => setTimeout(done, 700));
  strictEqual((await current())[0], CHAPTER);
  await vscode.commands.executeCommand('worldbook.contextFollow');
  strictEqual((await snapshot()).slot!.file.currentPath, vscode.workspace.asRelativePath(target));

  // A permission belongs to one task and never reaches another background.
  await open(CHAPTER);
  background.setAllowed(folder, SECRET_ID, true);
  strictEqual((await snapshot()).allowed.length, 1);
  await open(SELLER);
  strictEqual((await snapshot()).allowed.length, 0);
  await open(CHAPTER);
  strictEqual((await snapshot()).allowed.length, 1);
  background.setAllowed(folder, SECRET_ID, false);
  strictEqual(texts().some((text) => text.includes(SECRET_ID)), false);

  // Create, duplicate and rename with the suggested names.
  await open(SELLER);
  strictEqual(await accept('taskCreate'), true);
  deepStrictEqual(await current(), [SELLER, 'Task 2']);
  deepStrictEqual(background.getTask(folder).instruction, '');
  await background.setTask(folder, { ...background.getTask(folder), instruction: '第二件事。' });
  strictEqual(await accept('taskCopy'), true);
  deepStrictEqual(await current(), [SELLER, 'Task 2 copy']);
  strictEqual(background.getTask(folder).instruction, '第二件事。');
  await background.renameTask(folder, (await snapshot()).slot!.stored!, '第三件事');
  deepStrictEqual((await snapshot()).tasks.map(({ name }) => name).sort(),
    ['Task 1', 'Task 2', '第三件事'].sort());
  strictEqual((await snapshot()).tasks.find(({ name }) => name === 'Task 1')!.task.instruction, '來自別處。');

  // The handoff uses the task that is shown.
  const confirm = async () => true;
  strictEqual(await handoff.copy({
    confirm, chooseFolder: async () => undefined, includeImage: confirm,
  }), true);
  match(await vscode.env.clipboard.readText(), /第二件事。/);

  // Deleting leaves the others, and the last one leaves the defaults.
  await open(SELLER);
  for (const left of [2, 1, 0]) {
    const { file } = (await snapshot()).slot!.stored!;
    strictEqual(await background.removeTask(folder, (await snapshot()).slot!.stored!, false), true);
    strictEqual(existsSync(join(directory, file)), false);
    strictEqual((await snapshot()).tasks.length, left);
  }
  deepStrictEqual(await current(), [SELLER, undefined]);
  deepStrictEqual(texts(), original);

  // Moving the entry keeps its tasks. Without the entry they stay, and can move to another file.
  const moved = 'notes/content/chapters/第十二聲.md';
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  renameSync(join(root, CHAPTER), join(root, moved));
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  await open(moved);
  strictEqual((await snapshot()).tasks.length, 2);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  rmSync(join(root, moved));
  await open(MENDER);
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  await until(async () => (await snapshot()).orphans.length === 2, 'The lost tasks are not listed.');
  const orphan = (await background.getChildren()).flatMap((item) =>
    item.kind === 'group' ? item.children : []).find((item) => item.kind === 'orphan')!;
  strictEqual(background.getTreeItem(orphan).contextValue, 'orphanTask');
  strictEqual(await vscode.commands.executeCommand('worldbook.taskAttach', orphan), true);
  strictEqual((await snapshot()).orphans.length, 1);
  strictEqual((await current())[1], orphan.kind === 'orphan' ? orphan.task.name : '');

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
