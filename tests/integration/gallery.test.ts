import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { rmSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { Gallery } from '../../src/editor/gallery-view';
import type { WorldbookViews } from '../../src/extension';

const isGallery = (tab: vscode.Tab) =>
  tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('worldbook.gallery');

const findTabs = () => vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).filter(isGallery);

async function until(check: () => boolean | Promise<boolean>, message: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!await check()) {
    ok(Date.now() < deadline, message);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Uses a project whose pictures are ignored by Git, prepared in run.ts. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.all.find(({ packageJSON }) => packageJSON.name === 'worldbook');
  const { gallery } = await extension!.activate() as WorldbookViews;
  const root = vscode.workspace.workspaceFolders![0]!.uri;
  const file = (path: string) => vscode.Uri.joinPath(root, path);
  const show = (id: string) => vscode.window.showTextDocument(
    file('notes/characters/' + id + '.md'), { viewColumn: vscode.ViewColumn.One });
  const paths = ({ groups }: Gallery) => groups.map(({ images }) => images.map(({ path }) => path));

  await show('chr_seller');
  await vscode.commands.executeCommand('worldbook.showImages');
  await until(() => /賣燈人/.test(findTabs()[0]?.label ?? ''), 'The gallery did not open.');
  const shown = await gallery.read();
  match(shown.title, /賣燈人/);
  const young = 'pictures/portraits/lamp_seller/young/front.png';
  const market = 'pictures/scenes/market/lamp_seller_01.png';
  deepStrictEqual(paths(shown), [
    ['pictures/portraits/lamp_seller/old/front.png', young], [market],
  ]);
  deepStrictEqual(shown.groups[0]!.images.map(({ folders }) => folders), ['old', 'young']);
  strictEqual(findTabs().length, 1);

  // The panel follows the author, keeps the entry while another tab has the focus and stays single.
  await show('chr_keeper');
  await until(() => /修鐘人/.test(findTabs()[0]!.label), 'The gallery did not follow the editor.');
  deepStrictEqual((await gallery.read()).groups.map(({ missing }) => missing),
    [['picture_key'], ['picture_key']]);
  await show('chr_seller');
  await vscode.commands.executeCommand('worldbook.showImages');
  await until(() => /賣燈人/.test(findTabs()[0]!.label), 'The gallery did not return.');
  strictEqual(findTabs().length, 1);

  await gallery.run('copy', market);
  strictEqual(await vscode.env.clipboard.readText(), market);
  await gallery.run('copy', 'notes/characters/chr_keeper.md');
  strictEqual(await vscode.env.clipboard.readText(), market);
  await gallery.run('open', young);
  const isOpen = () => vscode.window.tabGroups.all[0]!.tabs.some(({ input }) =>
    input instanceof vscode.TabInputCustom && input.uri.path.endsWith(young));
  await until(isOpen, 'The image did not open beside the gallery.');
  match((await gallery.read()).title, /賣燈人/);

  // The other entries of an image open where the author writes, and link back.
  const place = 'notes/places/plc_market.md';
  const seller = 'notes/characters/chr_seller.md';
  deepStrictEqual(shown.groups[0]!.images.map(({ owners }) => owners), [[], []]);
  deepStrictEqual(shown.groups[1]!.images[0]!.owners,
    [{ path: place, label: '夜市', type: '地點' }]);
  await gallery.run('copy', place);
  strictEqual(await vscode.env.clipboard.readText(), market);
  await gallery.run('open', place);
  await until(() => /夜市/.test(findTabs()[0]!.label), 'The gallery did not follow the link.');
  strictEqual(vscode.window.activeTextEditor!.viewColumn, vscode.ViewColumn.One);
  await until(async () => (await gallery.refresh())?.groups[0]!.images[0]!.owners[0]!.path === seller,
    'The place does not link back.');
  await gallery.run('open', seller);
  await until(() => /賣燈人/.test(findTabs()[0]!.label), 'The gallery did not link back.');

  // New and deleted images appear without running the command again.
  const added = file('pictures/scenes/market/lamp_seller_02.png').fsPath;
  const count = async () => paths(await gallery.read())[1]!.length;
  writeFileSync(added, '');
  await until(async () => await count() === 2, 'The new image was not found.');
  rmSync(added);
  await until(async () => await count() === 1, 'The deleted image is still listed.');

  await show('../towns/twn_harbor');
  const other = await gallery.read();
  deepStrictEqual(other.groups, []);
  match(other.notice!, /城鎮/);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
