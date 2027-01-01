import { ok, strictEqual } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';

const LAMP_SELLER = 'notes/content/characters/chr_5w8jm4r7hq2c.md';

/** Runs in the clock tower example. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const { queries, preview } = await vscode.extensions
    .getExtension<WorldbookViews>('ZetsuBouKyo.worldbook')!.activate();
  const open = (path: string) => vscode.workspace.openTextDocument(vscode.Uri.file(path));
  const render = (input: vscode.TextDocument | string) =>
    vscode.commands.executeCommand<string>('markdown.api.render', input);
  const until = async (document: vscode.TextDocument, check: (html: string) => boolean) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const html = await render(document);
      if (check(html)) {
        return html;
      }
      ok(Date.now() < deadline, html);
      await new Promise((done) => setTimeout(done, 50));
    }
  };

  // The example page shows a table and a list, with links that lead from the page to the entry.
  const page = await open(join(root, 'notes/views/characters.md'));
  const first = await until(page, (html) => html.includes('<table>'));
  ok(first.includes('<th>Entry (2)</th><th>英文名</th>'), first);
  ok(first.includes('href="../content/characters/chr_5w8jm4r7hq2c.md"'), first);
  ok(first.includes('>守夜會</a>') && first.includes('>敲鐘的規矩</a>'), first);
  strictEqual(first.includes('SORT'), false);
  // The place in the file is kept, so that the preview scrolls along with the editor.
  ok(/<div class="code-line" data-line="\d+">/.test(first), first);

  const shown: string[] = [];
  const watched = queries as unknown as { render(...values: unknown[]): string };
  const original = watched.render;
  watched.render = (...values) => {
    const html = original.apply(queries, values);
    shown.push(html);
    return html;
  };
  // The open preview works with unsaved changes of an entry.
  await vscode.commands.executeCommand('markdown.showPreview', page.uri);
  const entry = await open(join(root, LAMP_SELLER));
  const text = entry.getText();
  const edit = new vscode.WorkspaceEdit();
  const at = text.indexOf('賣燈人');
  edit.replace(entry.uri, new vscode.Range(entry.positionAt(at), entry.positionAt(at + 3)), '點燈人');
  strictEqual(await vscode.workspace.applyEdit(edit), true);
  strictEqual(entry.isDirty, true);
  // Nothing else renders here, so this is the open preview itself.
  const deadline = Date.now() + 8000;
  while (!shown.some((html) => html.includes('>點燈人</a>'))) {
    ok(Date.now() < deadline, 'the open preview was not updated');
    await new Promise((done) => setTimeout(done, 50));
  }
  await until(page, (html) => html.includes('>點燈人</a>') && !html.includes('>賣燈人</a>'));

  // Problems name the line of the file. Other code blocks stay as they are.
  const write = async (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return open(path);
  };
  const broken = await render(await write(join(root, 'notes/views/a b/broken.md'),
    '# 頁面\n\n```dataview\nLIST\nWHERE contains(countries, (c) => c)\n```\n\n' +
    '```yaml\nLIST: 1\n```\n\n```dataviewjs\ndv.pages()\n```\n\n' +
    '```dataview\nLIST FROM "nowhere"\n```\n'));
  ok(broken.includes('Line 5: &#34;=&#62;&#34; only fits the condition of filter'), broken);
  ok(broken.includes('No entries match this query. Queries do not read the folder &#34;nowhere&#34;.'), broken);
  ok(broken.includes('language-yaml') && broken.includes('dv.pages()'), broken);

  // The number of references follows the entries, also before they are saved.
  const counts = await write(join(root, 'notes/views/countries.md'), '```dataview\n' +
    'TABLE WITHOUT ID link(country.file.link, "國度頁") AS 國度, ' +
    'length(filter(rows.type, (t) => t = "character")) AS 角色數\n' +
    'FROM "notes/content/countries" OR "notes/content/characters"\n' +
    'FLATTEN choice(type = "country", list(id), countries) AS country_id\n' +
    'GROUP BY country_id\n' +
    'FLATTEN filter(rows, (r) => r.type = "country")[0] AS country\n' +
    'WHERE country\n```\n');
  await until(counts, (html) => html.includes('>國度頁</a></td><td>2</td>'));
  const leave = new vscode.WorkspaceEdit();
  const place = entry.getText().indexOf('countries: [cty_4h8mq2w7kx9d]');
  leave.delete(entry.uri, new vscode.Range(
    entry.positionAt(place), entry.positionAt(place + 'countries: [cty_4h8mq2w7kx9d]'.length)));
  strictEqual(await vscode.workspace.applyEdit(leave), true);
  await until(counts, (html) => html.includes('>國度頁</a></td><td>1</td>'));

  // Files of the listed folders are shown as well, and follow changes that are not saved.
  const tasks = await open(join(root, 'notes/views/tasks.md'));
  const todo = await until(tasks, (html) => html.includes('>整理燈的價格</a>'));
  ok(todo.includes('<th>Entry (2)</th>') &&
    todo.includes('href="../tasks/002_lamp_prices.md"'), todo);
  const job = await open(join(root, 'notes/tasks/002_lamp_prices.md'));
  const finish = new vscode.WorkspaceEdit();
  const status = job.getText().indexOf('ready');
  finish.replace(job.uri,
    new vscode.Range(job.positionAt(status), job.positionAt(status + 5)), 'done');
  strictEqual(await vscode.workspace.applyEdit(finish), true);
  await until(tasks, (html) => html.includes('<th>Entry (1)</th>') && !html.includes('>整理燈的價格</a>'));
  await write(join(root, 'notes/tasks/004_new.md'), '# 新的待辦\n');
  await until(tasks, (html) => html.includes('>新的待辦</a>'));
  strictEqual(vscode.languages.getDiagnostics()
    .some(([uri, found]) => uri.path.includes('/notes/tasks/') && found.length), false);

  const outside = await render(await write(join(dirname(root), 'outside.md'),
    '```dataview\nLIST\n```\n'));
  ok(outside.includes('This page is not in a Worldbook project'), outside);

  // Text on its way to somewhere else keeps its query, without any result.
  const plain = await render(page.getText());
  ok(plain.includes('SORT name_zh_tw ASC') && !plain.includes('<table>'), plain);

  // Worldbook's own preview shows the page too, although it is not an entry.
  const own = async (path: string) => {
    await vscode.window.showTextDocument(vscode.Uri.file(join(root, path)),
      { viewColumn: vscode.ViewColumn.One });
    await vscode.commands.executeCommand('worldbook.previewEntry');
    const end = Date.now() + 8000;
    for (;;) {
      const shown = await preview.refresh();
      if (shown?.source?.path === path) {
        return shown;
      }
      ok(Date.now() < end, 'no preview of ' + path);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const list = await own('notes/views/characters.md');
  strictEqual(list.heading, 'characters.md');
  ok(list.text.includes('<th>Entry (2)</th>') && list.text.includes('>點燈人</a>'), list.text);
  ok(list.properties.includes('This page is not an entry.'), list.properties);
  ok(!/wbquery|SORT|data-line/.test(list.text), list.text);
  await preview.openLink('../content/characters/chr_9t3vk6p2ndx7.md');
  ok(vscode.window.activeTextEditor!.document.uri.path.endsWith('chr_9t3vk6p2ndx7.md'));

  // Queries also work in the text of an entry. Lines count from the start of the file.
  const fact = 'notes/lore/facts/fct_6t3ym9r2wq8c.md';
  const source = await open(join(root, fact));
  const added = new vscode.WorkspaceEdit();
  added.insert(source.uri, source.lineAt(source.lineCount - 1).range.end,
    '\n\n- 清單\n\n  ~~~dataview\n  LIST WHERE type = "country"\n  ~~~\n\n' +
    '```dataview\nLIST WHERE file.mtime\n```\n\n````markdown\n```dataview\nLIST\n```\n````\n');
  strictEqual(await vscode.workspace.applyEdit(added), true);
  const { text: shownText } = await own(fact);
  const wrong = source.getText().split(/\r?\n/).indexOf('LIST WHERE file.mtime') + 1;
  ok(shownText.includes('>鐘樓鎮</a>'), shownText);
  ok(shownText.includes(`Line ${wrong}: Worldbook does not support`), shownText);
  ok(/```dataview\s/.test(shownText) && !shownText.includes('wbquery'), shownText);

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
