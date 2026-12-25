import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { EntryPreview, Preview } from '../../src/editor/entry-preview';
import type { WorldbookViews } from '../../src/extension';

const isPreview = (tab: vscode.Tab) =>
  tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('worldbook.preview');

const findTabs = () => vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).filter(isPreview);

async function until(check: () => boolean | Promise<boolean>, message: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!await check()) {
    ok(Date.now() < deadline, message);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Checks the text of the notes that run.ts prepares, and what its links open. */
async function checkText(
  preview: EntryPreview,
  root: vscode.Uri,
  show: (id: string) => Thenable<vscode.TextEditor>,
): Promise<void> {
  const active = () => vscode.window.activeTextEditor!;
  const isAt = (name: string, line: number) => () =>
    active().document.uri.path.endsWith(name) && active().selection.active.line === line;
  const listFiles = () => readdirSync(root.fsPath, { recursive: true }).sort();
  const files = listFiles();

  const editor = await show('chr_writer');
  const { text, heading } = (await preview.refresh())!;
  strictEqual(heading, '抄寫員 · 角色');
  match(text, /<h2[^>]*>外貌<\/h2>/);
  match(text, /<td><a class="entry" [^>]*data-entry="chr_seller"[^>]*>賣燈人<\/a><\/td>/);
  match(text, /data-section="攤位"[^>]*>他的攤位<\/a>/);
  match(text, /<span class="missing"[^>]*>\[\[守夜人\]\]<\/span>/);
  match(text, /<code>\[\[chr_seller\]\]<\/code>/);
  ok(!/wblink|data-line|picture_key/.test(text));

  // Each heading leads to its own line, also when two have the same text.
  const { headings, properties } = (await preview.refresh())!;
  const lines = editor.document.getText().split(/\r?\n/);
  deepStrictEqual(headings.map((line) => lines[line - 1]), ['## 外貌', '### 外貌', '[[chr_seller]]的事']);
  strictEqual(text.match(/data-heading/g)!.length, headings.length);
  const cursor = () => editor.selection.active.line + 1;
  const before = cursor();
  await preview.goToHeading(1, false);
  strictEqual(cursor(), before);
  await preview.goToHeading(9, true);
  strictEqual(cursor(), before);
  await preview.goToHeading(1, true);
  strictEqual(cursor(), headings[1]);
  const outline = vscode.workspace.getConfiguration('worldbook.preview');
  await outline.update('outlineScrollsEditor', true, vscode.ConfigurationTarget.Global);
  await preview.goToHeading(0, false);
  strictEqual(cursor(), headings[0]);
  await outline.update('outlineScrollsEditor', undefined, vscode.ConfigurationTarget.Global);

  // Every field is listed as written. Names replace declared IDs, and author text stays text.
  deepStrictEqual([...properties.matchAll(/<(?:th scope="row"|dt)>(.*?)</g)].map(([, key]) => key),
    ['id', 'type', 'name', 'known_by', 'stall', '2', '1']);
  match(properties, /data-entry="chr_seller"[^>]*>賣燈人<\/a><\/li><li><span class="missing"[^>]*>chr_nobody</);
  match(properties, /&#60;b&#62;二&#60;\/b&#62;/);

  // Unsaved text is shown, and links use the current name.
  await editor.edit((edit) => edit.insert(editor.document.positionAt(
    editor.document.getText().length), '\n尚未存檔的句子。\n'));
  await until(async () => /尚未存檔的句子/.test((await preview.read()).text),
    'The unsaved text is missing.');
  ok(editor.document.isDirty);
  await vscode.commands.executeCommand('workbench.action.files.revert');

  await preview.openEntry('守夜人');
  ok(active().document.uri.path.endsWith('chr_writer.md'));
  await preview.openEntry('chr_seller', '攤位');
  await until(isAt('chr_seller.md', 11), 'The link did not open its heading.');
  strictEqual(active().viewColumn, vscode.ViewColumn.One);
  await show('chr_writer');
  await until(async () => /抄寫員/.test((await preview.refresh())?.title ?? ''), 'No writer.');
  await preview.openLink('../places/plc_market.md#L3');
  await until(isAt('plc_market.md', 2), 'The Markdown link did not open its line.');
  await show('chr_writer');
  await until(async () => /抄寫員/.test((await preview.refresh())?.title ?? ''), 'No writer.');
  for (const link of ['missing.md', '../../../outside.md', '..%5C..%5C..%5Coutside.md', '%', '#x']) {
    await preview.openLink(link);
    ok(active().document.uri.path.endsWith('chr_writer.md'), link);
  }
  deepStrictEqual(listFiles(), files);

  // The page only runs its own script. A project cannot turn on online images, but the author can.
  const policy = () => /Content-Security-Policy" content="([^"]*)"/.exec(preview.page!)![1]!;
  match(policy(), /^default-src 'none'.*script-src 'nonce-[0-9a-f]+'/);
  ok(!/unsafe| https:;/.test(policy()));
  const settings = vscode.workspace.getConfiguration('worldbook.preview');
  strictEqual(settings.get('loadOnlineImages'), false);
  await settings.update('loadOnlineImages', true, vscode.ConfigurationTarget.Global);
  await until(() => / https:;/.test(policy()), 'The setting had no effect.');
  await settings.update('loadOnlineImages', undefined, vscode.ConfigurationTarget.Global);
  await until(() => !/ https:;/.test(policy()), 'The setting could not be turned off.');

  // An entry that cannot be read says so and returns once it is fixed.
  await active().edit((edit) => edit.insert(new vscode.Position(1, 0), 'broken: [\n'));
  await until(async () => /Problems/.test((await preview.read()).notice ?? ''), 'No notice.');
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until(async () => !(await preview.read()).notice, 'The entry did not return.');
}

/** Uses a project whose pictures are ignored by Git, prepared in run.ts. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.all.find(({ packageJSON }) => packageJSON.name === 'worldbook');
  const { preview } = await extension!.activate() as WorldbookViews;
  const root = vscode.workspace.workspaceFolders![0]!.uri;
  const file = (path: string) => vscode.Uri.joinPath(root, path);
  const show = (id: string) => vscode.window.showTextDocument(
    file('notes/characters/' + id + '.md'), { viewColumn: vscode.ViewColumn.One });
  const paths = ({ gallery }: Preview) => gallery.groups.map(({ images }) => images.map(({ path }) => path));

  await show('chr_seller');
  await vscode.commands.executeCommand('worldbook.previewEntry');
  await until(() => /賣燈人/.test(findTabs()[0]?.label ?? ''), 'The preview did not open.');
  const shown = await preview.read();
  match(shown.title, /賣燈人/);
  const young = 'pictures/portraits/lamp_seller/young/front.png';
  const market = 'pictures/scenes/market/lamp_seller_01.png';
  deepStrictEqual(paths(shown), [
    ['pictures/portraits/lamp_seller/old/front.png', young], [market],
  ]);
  deepStrictEqual(shown.gallery.groups[0]!.images.map(({ folders }) => folders), ['old', 'young']);
  strictEqual(findTabs().length, 1);

  // The panel follows the author, keeps the entry while another tab has the focus and stays single.
  await show('chr_keeper');
  await until(() => /修鐘人/.test(findTabs()[0]!.label), 'The preview did not follow the editor.');
  deepStrictEqual((await preview.read()).gallery.groups.map(({ missing }) => missing),
    [['picture_key'], ['picture_key']]);
  await show('chr_seller');
  await vscode.commands.executeCommand('worldbook.previewEntry');
  await until(() => /賣燈人/.test(findTabs()[0]!.label), 'The preview did not return.');
  strictEqual(findTabs().length, 1);

  await preview.run('copy', market);
  strictEqual(await vscode.env.clipboard.readText(), market);
  await preview.run('copy', 'notes/characters/chr_keeper.md');
  strictEqual(await vscode.env.clipboard.readText(), market);
  await preview.run('open', young);
  const isOpen = () => vscode.window.tabGroups.all[0]!.tabs.some(({ input }) =>
    input instanceof vscode.TabInputCustom && input.uri.path.endsWith(young));
  await until(isOpen, 'The image did not open beside the preview.');
  match((await preview.read()).title, /賣燈人/);

  // The other entries of an image open where the author writes, and link back.
  const place = 'notes/places/plc_market.md';
  const seller = 'notes/characters/chr_seller.md';
  deepStrictEqual(shown.gallery.groups[0]!.images.map(({ owners }) => owners), [[], []]);
  deepStrictEqual(shown.gallery.groups[1]!.images[0]!.owners,
    [{ path: place, label: '夜市', type: '地點' }]);
  await preview.run('copy', place);
  strictEqual(await vscode.env.clipboard.readText(), market);
  await preview.run('open', place);
  await until(() => /夜市/.test(findTabs()[0]!.label), 'The preview did not follow the link.');
  strictEqual(vscode.window.activeTextEditor!.viewColumn, vscode.ViewColumn.One);
  await until(async () => (await preview.refresh())?.gallery.groups[0]!.images[0]!.owners[0]!.path === seller,
    'The place does not link back.');
  await preview.run('open', seller);
  await until(() => /賣燈人/.test(findTabs()[0]!.label), 'The preview did not link back.');

  // New and deleted images appear without running the command again.
  const added = file('pictures/scenes/market/lamp_seller_02.png').fsPath;
  const count = async () => paths(await preview.read())[1]!.length;
  writeFileSync(added, '');
  await until(async () => await count() === 2, 'The new image was not found.');
  rmSync(added);
  await until(async () => await count() === 1, 'The deleted image is still listed.');

  await show('../towns/twn_harbor');
  const other = await preview.read();
  deepStrictEqual(other.gallery.groups, []);
  match(other.gallery.notice!, /城鎮/);
  strictEqual(other.heading, '燈港 · 城鎮');

  await checkText(preview, root, show);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
