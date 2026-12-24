import { strictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { searchEntries } from '../../src/core/entry-search';
import type { WorldbookViews } from '../../src/extension';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { getSyntheticId } from './synthetic';

const MEGABYTE = 2 ** 20;

const pause = (time: number) => new Promise((done) => setTimeout(done, time));

/** Runs inside the extension host, so that times and memory are those of the real extension. */
export async function run(): Promise<void> {
  const count = Number(process.env.WORLDBOOK_BENCHMARK_COUNT);
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const report: Record<string, number> = {};
  const measure = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => {
    const start = performance.now();
    const result = await work();
    report[name] = performance.now() - start;
    return result;
  };

  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const views = await extension.activate();
  const last = join(root, 'notes/lore/facts', getSyntheticId(count - 1) + '.md');
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(last));
  const { background, related } = views;
  // The extension starts indexing by itself. Wait for it, so that later steps run alone.
  while ((await background.getSnapshot())?.index.entries.length !== count) {
    await pause(20);
  }
  report['host start to first index (ms)'] = performance.now();
  await pause(1000);

  // A separate index gives the cost of one full read, without the start of the editor.
  const indexes = new ProjectIndexes();
  const index = (await measure('full index (ms)', () => indexes.get(root)))!;
  strictEqual(index.entries.length, count);
  strictEqual(index.problems.length, 0);

  const name = '合成條目' + (count - 1) + '號';
  const byName = await measure('search by name (ms)', () => searchEntries(index, name));
  strictEqual(byName[0]!.entry.id, getSyntheticId(count - 1));
  await measure('search in text, no match (ms)', () => searchEntries(index, '不存在的句子'));
  await measure('update one file (ms)', () =>
    indexes.update(root, ['notes/lore/facts/' + getSyntheticId(count - 1) + '.md']));

  // From typing to the new result in both side views, including the update delay.
  const end = editor.document.lineAt(editor.document.lineCount - 1).range.end;
  editor.selection = new vscode.Selection(end, end);
  // Let the update caused by moving the cursor pass first.
  await pause(1000);
  let updates = 0;
  const listener = background.onDidChangeTreeData(() => { updates++; });
  await measure('edit to refreshed views (ms)', async () => {
    await editor.edit((edit) => edit.insert(end, '合成條目4號離開了。'));
    for (let seen = 0; ; seen = updates) {
      while (updates === seen) {
        await pause(5);
      }
      const snapshot = await background.getSnapshot();
      if (snapshot?.result.items.some(({ entry }) => entry.id === getSyntheticId(4))) {
        break;
      }
    }
    await background.getChildren();
    await related.getChildren();
  });
  listener.dispose();
  await measure('read background view (ms)', () => background.getChildren());
  await vscode.commands.executeCommand('workbench.action.files.revert');

  report['extension host memory (MB)'] = process.memoryUsage().rss / MEGABYTE;
  writeFileSync(process.env.WORLDBOOK_BENCHMARK_REPORT!, JSON.stringify(report));
  strictEqual(readFileSync(last, 'utf8').includes('離開了'), false);
  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
