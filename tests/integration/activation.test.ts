import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import type { EntryType } from '../../src/core/project-config';
import type { CreatedEntry } from '../../src/editor/entry-files';

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('worldbook-local.worldbook');
  ok(extension, 'Worldbook was not discovered');
  const result = await vscode.commands.executeCommand<string>('worldbook.showStatus');
  strictEqual(extension.isActive, true);
  const expected = vscode.env.language === 'zh-tw' ? '世界書已啟動。' : 'Worldbook is active.';
  strictEqual(result, expected);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  const root = join(dirname(report), 'project');
  strictEqual(vscode.workspace.workspaceFolders?.length, 1);
  strictEqual(vscode.workspace.workspaceFolders[0]?.uri.fsPath, vscode.Uri.file(root).fsPath);
  deepStrictEqual(readdirSync(root), []);
  const initialize = () =>
    vscode.commands.executeCommand<{ created: number }>('worldbook.initializeProject');
  strictEqual((await initialize()).created, 8);
  const path = join(root, '.worldbook', 'config.yaml');
  const edited = readFileSync(path, 'utf8').trimEnd() + `
  planet:
    label: 星球
    prefix: pln
    directory: notes/content/planets
`;
  writeFileSync(path, edited);
  const types = await vscode.commands.executeCommand<EntryType[]>('worldbook.showTypes');
  strictEqual(types.find((type) => type.key === 'planet')?.label, '星球');
  strictEqual((await initialize()).created, 0);
  strictEqual(readFileSync(path, 'utf8'), edited);
  deepStrictEqual(readdirSync(join(root, 'notes/content/planets')), []);
  const create = (type: string, name: string) =>
    vscode.commands.executeCommand<CreatedEntry>('worldbook.createEntry', { type, name });
  const planet = await create('planet', '星港');
  match(planet.id, /^pln_[a-z0-9]{12}$/);
  const expectedPath = join(root, 'notes/content/planets', planet.id + '.md');
  strictEqual(planet.path, vscode.Uri.file(expectedPath).fsPath);
  match(readFileSync(planet.path, 'utf8'), /name_zh_tw: 星港/);
  const actor = await create('character', '');
  match(actor.id, /^chr_[a-z0-9]{12}$/);
  strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, actor.path);
  const body = readFileSync(actor.path, 'utf8');
  match(body, /name_status: unnamed/);
  match(body, /## 人物印象/);
  strictEqual(body.includes('id: ' + actor.id), true);
  strictEqual(readdirSync(join(root, '.worldbook/used-ids')).length, 2);
  const rebuild = () => vscode.commands.executeCommand('worldbook.rebuildIndex');
  deepStrictEqual(await rebuild(), { entries: 2, problemFiles: 0 });
  const damaged = join(root, 'notes/lore/facts/damaged.md');
  writeFileSync(damaged, '---\nid: [\n---\n');
  deepStrictEqual(await rebuild(), { entries: 2, problemFiles: 1 });
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
