import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import {
  mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import * as vscode from 'vscode';
import type { EntryType } from '../../src/core/project-config';
import type { CreatedEntry } from '../../src/editor/entry-files';
import type { HandoffPrompts } from '../../src/editor/handoff-commands';
import type { WorldbookViews } from '../../src/extension';

// Waits for exactly the expected codes, so leftovers from an earlier step also fail.
async function expectProblems(root: string, expected: Record<string, string[]>): Promise<void> {
  const read = () => vscode.languages.getDiagnostics()
    .map(([uri, items]) => [
      relative(root, uri.fsPath).replaceAll('\\', '/'),
      ...items.filter((item) => item.source === 'Worldbook').map((item) => String(item.code)),
    ])
    .filter((item) => item.length > 1)
    .sort();
  const wanted = Object.entries(expected).map(([path, codes]) => [path, ...codes]).sort();
  const deadline = Date.now() + 8000;
  while (JSON.stringify(read()) !== JSON.stringify(wanted) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  deepStrictEqual(read(), wanted);
}

async function checkLiveDiagnostics(root: string, actor: CreatedEntry): Promise<void> {
  const country = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type: 'country', name: '霧港' });
  const path = (file: string) => relative(root, file).replaceAll('\\', '/');
  const actorPath = path(actor.path);
  const document = await vscode.workspace.openTextDocument(actor.path);
  const insert = async (text: string) => {
    await vscode.window.showTextDocument(document);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), text);
    strictEqual(await vscode.workspace.applyEdit(edit), true);
  };

  const body = document.getText();
  // Unsaved edits are checked, and undoing them removes the result.
  await insert('countries: [cty_unknown]\n');
  strictEqual(document.isDirty, true);
  await expectProblems(root, { [actorPath]: ['reference-missing'] });
  const [problem] = vscode.languages.getDiagnostics(document.uri);
  deepStrictEqual(problem?.range, new vscode.Range(1, 12, 1, 23));
  strictEqual(problem.message, vscode.env.language === 'zh-tw'
    ? '此專案沒有 ID 為「cty_unknown」的條目。'
    : 'No entry in this project has the ID "cty_unknown".');
  // Undo acts on the focused editor, which another window can briefly interrupt.
  for (let attempt = 0; attempt < 50 && document.isDirty; attempt++) {
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('undo');
    await new Promise((done) => setTimeout(done, 100));
  }
  strictEqual(document.getText(), body);
  await expectProblems(root, {});

  // Another program deletes and restores the target of a saved reference.
  await insert('countries: [' + country.id + ']\n');
  strictEqual(await document.save(), true);
  const target = readFileSync(country.path, 'utf8');
  rmSync(country.path);
  await expectProblems(root, { [actorPath]: ['reference-missing'] });
  writeFileSync(country.path, target);
  await expectProblems(root, {});

  // Links to generated IDs are warnings; other text may be an entry that is not written yet.
  const links = join(root, 'notes/lore/facts/links.md');
  writeFileSync(links, '---\nid: fct_links\ntype: fact\n---\n[[chr_a1b2c3d4e5f6]] [[送信人]]\n');
  await expectProblems(root, {
    'notes/lore/facts/links.md': ['link-missing', 'link-unresolved'],
  });
  const found = vscode.languages.getDiagnostics(vscode.Uri.file(links));
  deepStrictEqual(found.map(({ severity }) => severity),
    [vscode.DiagnosticSeverity.Warning, vscode.DiagnosticSeverity.Information]);
  deepStrictEqual(found[1]!.range, new vscode.Range(4, 23, 4, 26));
  match(found[1]!.message, vscode.env.language === 'zh-tw'
    ? /^找不到 ID 為「送信人」的條目。/ : /^No entry has the ID "送信人"\./);
  rmSync(links);
  await expectProblems(root, {});

  // Another program copies an entry, moves the folder holding the copy, then deletes it.
  const first = join(root, 'notes/lore/facts/first');
  const second = join(root, 'notes/lore/facts/second');
  const countryPath = path(country.path);
  mkdirSync(first);
  writeFileSync(join(first, 'copy.md'), target);
  await expectProblems(root, {
    [countryPath]: ['duplicate-id'], 'notes/lore/facts/first/copy.md': ['duplicate-id'],
  });
  renameSync(first, second);
  await expectProblems(root, {
    [countryPath]: ['duplicate-id'], 'notes/lore/facts/second/copy.md': ['duplicate-id'],
  });
  rmSync(second, { recursive: true });
  await expectProblems(root, {});

  const config = join(root, '.worldbook/config.yaml');
  const source = readFileSync(config, 'utf8');
  const codes = ['one', 'two'].map((name) => join(root, 'notes/lore/facts', name + '.md'));
  codes.forEach((file, order) => writeFileSync(file,
    `---\nid: fct_${order}\ntype: fact\ncode: signal\n---\n`));
  writeFileSync(config, source + '\nunique_fields:\n  - {field: code, types: [fact]}\n');
  await expectProblems(root, {
    'notes/lore/facts/one.md': ['field-repeated'], 'notes/lore/facts/two.md': ['field-repeated'],
  });
  const [repeated] = vscode.languages.getDiagnostics(vscode.Uri.file(codes[0]!));
  strictEqual(repeated!.severity, vscode.DiagnosticSeverity.Warning);
  deepStrictEqual(repeated!.range, new vscode.Range(3, 6, 3, 12));
  strictEqual(repeated!.relatedInformation?.[0]?.message, 'notes/lore/facts/two.md');
  match(repeated!.message, vscode.env.language === 'zh-tw' ? /^「code」的值「signal」/ : /"signal" of "code"/);
  codes.forEach((file) => rmSync(file));
  writeFileSync(config, source);
  await expectProblems(root, {});
  writeFileSync(config, 'types: [');
  await expectProblems(root, { '.worldbook/config.yaml': ['project-unavailable'] });
  writeFileSync(config, source.replace(/^    prefix: chr$/m, '    prefix: c/r\n    templte: a.md'));
  await expectProblems(root, {
    '.worldbook/config.yaml': ['project-unavailable', 'setting-unknown'],
  });
  const [unusable] = vscode.languages.getDiagnostics(vscode.Uri.file(config));
  const wrong = source.split(/\r?\n/).indexOf('    prefix: chr');
  deepStrictEqual(unusable!.range, new vscode.Range(wrong, 4, wrong, 10));
  match(unusable!.message, /character\.prefix/);
  // A setting without effect leaves the project working.
  writeFileSync(config, source.trimEnd() + '\nserch_fields: [name_en]\n');
  await expectProblems(root, { '.worldbook/config.yaml': ['setting-unknown'] });
  match(vscode.languages.getDiagnostics(vscode.Uri.file(config))[0]!.message, /search_fields/);
  writeFileSync(config, source.trimEnd() +
    '\n  idea:\n    label: Idea\n    prefix: ide\n    directory: notes/proposals/ideas\n');
  await expectProblems(root, { '.worldbook/config.yaml': ['directory-excluded'] });
  match(vscode.languages.getDiagnostics(vscode.Uri.file(config))[0]!.message,
    vscode.env.language === 'zh-tw' ? /^不會讀取「notes\/proposals\/ideas」/ : /"notes\/proposals" is excluded/);
  writeFileSync(config, source);
  await expectProblems(root, {});
}

/** Types like an author and accepts what appears by itself. */
async function checkTyping(root: string): Promise<void> {
  const actor = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type: 'character', name: '敲鐘的人' });
  const path = join(root, 'notes/lore/events/typing.md');
  writeFileSync(path, '---\nid: evt_typing\ntype: event\n\n---\n');
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(path));
  editor.selection = new vscode.Selection(3, 0, 3, 0);
  const line = () => editor.document.lineAt(3).text;
  const write = async (text: string) => {
    await vscode.commands.executeCommand('type', { text });
  };
  const accept = async () => {
    // Nothing asks for the list here. It has to open by itself, and only then this has an effect.
    const before = line();
    for (let attempt = 0; attempt < 40 && line() === before; attempt++) {
      await new Promise((done) => setTimeout(done, 200));
      await vscode.commands.executeCommand('acceptSelectedSuggestion');
    }
    await new Promise((done) => setTimeout(done, 300));
  };
  await write('parti');
  await accept();
  strictEqual(line(), 'participants: []');
  await write('敲鐘');
  await accept();
  strictEqual(line(), 'participants: [' + actor.id + ']');
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  rmSync(path);
  rmSync(actor.path);
}

/** Links with a heading lead to it, or to the start of the entry when it is missing. */
async function checkSectionLinks(root: string): Promise<void> {
  const actor = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type: 'character', name: '引水人' });
  const uri = vscode.Uri.file(join(root, 'notes/lore/facts/sections.md'));
  const path = 'notes/lore/facts/sections.md';
  const source = readFileSync(actor.path, 'utf8');
  writeFileSync(actor.path, source + '\n## 外貌\n');
  const line = source.split('\n').length;
  writeFileSync(uri.fsPath, '---\nid: "npc#1"\ntype: fact\n---\n[[' + actor.id + '#外貌]]\n');
  await expectProblems(root, { [path]: ['id-not-linkable'] });
  let [problem] = vscode.languages.getDiagnostics(uri);
  strictEqual(problem!.severity, vscode.DiagnosticSeverity.Information);
  match(problem!.message, vscode.env.language === 'zh-tw' ? /^內文無法用/ : /^Links in the text/);

  const document = await vscode.workspace.openTextDocument(uri);
  const end = 2 + actor.id.length;
  const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
    'vscode.executeInlayHintProvider', uri, new vscode.Range(0, 0, document.lineCount, 0));
  deepStrictEqual(hints.map(({ label, position }) => [label, position.character]),
    [['引水人', end]]);
  const checkTargets = async (character: number, expected: number) => {
    const position = new vscode.Position(4, character);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider', uri, position);
    match(hovers.flatMap(({ contents }) => contents)
      .map((item) => (item as vscode.MarkdownString).value).join(), /引水人/);
    const targets = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeDefinitionProvider', uri, position);
    deepStrictEqual(targets.map((target) => [target.uri.fsPath, target.range.start.line]),
      [[vscode.Uri.file(actor.path).fsPath, expected]]);
  };
  await checkTargets(4, line);
  await checkTargets(end + 2, line);
  const list = await vscode.commands.executeCommand<vscode.CompletionList>(
    'vscode.executeCompletionItemProvider', uri, new vscode.Position(4, end + 1));
  const headings = list.items.filter(({ detail }) => detail?.endsWith('.md'))
    .map(({ insertText }) => insertText);
  strictEqual(headings.includes('外貌]]'), true, headings.join());

  // Another program renames the heading. The link still opens the entry.
  writeFileSync(actor.path, source + '\n## 外觀\n');
  await expectProblems(root, { [path]: ['id-not-linkable', 'section-missing'] });
  problem = vscode.languages.getDiagnostics(uri).find(({ code }) => code === 'section-missing');
  strictEqual(problem!.severity, vscode.DiagnosticSeverity.Information);
  deepStrictEqual(problem!.range, new vscode.Range(4, end + 1, 4, end + 3));
  match(problem!.message, vscode.env.language === 'zh-tw' ? /章節/ : /has no heading "外貌"/);
  await checkTargets(end + 2, 1);
  rmSync(uri.fsPath);
  rmSync(actor.path);
  await expectProblems(root, {});
}

// Searches, moves down the list, accepts and returns the entry that was opened.
async function searchAndOpen(query: string, position = 0): Promise<CreatedEntry | undefined> {
  let isDone = false;
  const result = vscode.commands.executeCommand<CreatedEntry | undefined>(
    'worldbook.searchEntries', query);
  void result.then(() => { isDone = true; }, () => { isDone = true; });
  await new Promise((done) => setTimeout(done, 500));
  for (let step = 0; step < position; step++) {
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
  }
  for (let attempt = 0; attempt < 20 && !isDone; attempt++) {
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await new Promise((done) => setTimeout(done, 100));
  }
  if (!isDone) {
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
  }
  return result;
}

async function checkCharacterIdea(): Promise<void> {
  const entry = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createCharacter', '這個人喜歡收集蓋錯日期的郵戳');
  strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, entry.path);
  match(readFileSync(entry.path, 'utf8'), /name_status: unnamed/);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  strictEqual((await searchAndOpen('蓋錯日期'))?.id, entry.id);
  const document = vscode.window.activeTextEditor!.document;
  const edit = new vscode.WorkspaceEdit();
  const start = document.positionAt(document.getText().indexOf('name_zh_tw: ""'));
  edit.replace(document.uri, new vscode.Range(start, start.translate(0, 14)),
    'name_zh_tw: 郵戳收藏家');
  await vscode.workspace.applyEdit(edit);
  strictEqual(await document.save(), true);
  strictEqual((await searchAndOpen('郵戳收藏家'))?.id, entry.id);
}

async function checkCharacterSource(root: string): Promise<void> {
  const quote = '窗口那個人總會先把牆上的鐘撥慢五分鐘';
  const diary = join(root, 'notes', '日記 (一).md');
  const text = '# 日記\n\n天氣很好。\n每次我去寄信，' + quote + '。\n';
  writeFileSync(diary, text);
  const event = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type: 'event', name: '燈塔熄滅' });
  const eventText = readFileSync(event.path, 'utf8');
  const linkOf = async (file: string) => {
    const links = await vscode.commands.executeCommand<vscode.DocumentLink[]>(
      'vscode.executeLinkProvider', vscode.Uri.file(file), 10);
    strictEqual(links.length, 1);
    return links[0]!.target!;
  };

  const editor = await vscode.window.showTextDocument(vscode.Uri.file(diary));
  const start = editor.document.positionAt(text.indexOf(quote));
  editor.selection = new vscode.Selection(start, start.translate(0, quote.length));
  const quoted = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createCharacterFromSource');
  const draft = readFileSync(quoted.path, 'utf8');
  match(draft, /status: draft/);
  strictEqual(draft.includes('\n> ' + quote + '\n'), true);
  match(draft, /## 猜想（未定案）/);
  await vscode.commands.executeCommand('vscode.open', await linkOf(quoted.path));
  strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, vscode.Uri.file(diary).fsPath);
  strictEqual(vscode.window.activeTextEditor.selection.start.line, start.line);

  await vscode.window.showTextDocument(vscode.Uri.file(event.path),
    { selection: new vscode.Range(0, 0, 0, 0) });
  const asked = await vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createCharacterFromSource', '那晚誰還在海上？');
  match(readFileSync(asked.path, 'utf8'), /那晚誰還在海上？\n\n來源：\[燈塔熄滅\]/);
  await vscode.commands.executeCommand('vscode.open', await linkOf(asked.path));
  strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, event.path);
  strictEqual(readFileSync(diary, 'utf8'), text);
  strictEqual(readFileSync(event.path, 'utf8'), eventText);
}

/** Declared and undeclared fields each show the name once, and both lead to the entry. */
async function checkUndeclaredIds(): Promise<void> {
  const create = (type: string, name: string) => vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type, name });
  const actor = await create('character', '守夜人');
  const event = await create('event', '守夜');
  const document = await vscode.workspace.openTextDocument(event.path);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(1, 0), [
    `participants: ["${actor.id}"]`, 'shifts:', `  - keeper: ${actor.id}`,
    '    witness: chr_0000000000zz', '',
  ].join('\n'));
  await vscode.workspace.applyEdit(edit);
  await document.save();
  const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
    'vscode.executeInlayHintProvider', document.uri,
    new vscode.Range(0, 0, document.lineCount, 0));
  deepStrictEqual(hints.map(({ label, position }) => [label, position.line]).sort(),
    [['守夜人', 1], ['守夜人', 3]]);
  strictEqual(hints.find(({ position }) => position.line === 3)!.position.character,
    document.lineAt(3).text.length);
  const keeper = new vscode.Position(3, 16);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider', document.uri, keeper);
  match(hovers.flatMap(({ contents }) => contents)
    .map((item) => (item as vscode.MarkdownString).value).join(), /守夜人/);
  const targets = await vscode.commands.executeCommand<vscode.Location[]>(
    'vscode.executeDefinitionProvider', document.uri, keeper);
  deepStrictEqual(targets.map(({ uri }) => uri.fsPath), [vscode.Uri.file(actor.path).fsPath]);
}

async function checkNamesFollowRename({ related }: WorldbookViews): Promise<void> {
  const create = (type: string, name: string) => vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type, name });
  const actor = await create('character', '舊名字');
  const event = await create('event', '退潮');
  const document = await vscode.workspace.openTextDocument(event.path);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(1, 0), 'participants: [' + actor.id + ']\n');
  edit.insert(document.uri, new vscode.Position(document.lineCount, 0),
    '\n[[' + actor.id + '|舊名字]] 與 [[' + actor.id + ']]\n');
  await vscode.workspace.applyEdit(edit);
  await document.save();
  const text = document.getText();
  const read = async () => {
    const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
      'vscode.executeInlayHintProvider', document.uri,
      new vscode.Range(0, 0, document.lineCount, 0));
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider', document.uri, new vscode.Position(1, 18));
    const groups = await related.getChildren();
    const items = (await Promise.all(groups.map((group) => related.getChildren(group)))).flat();
    return {
      hints: hints.map(({ label }) => label),
      hover: hovers.flatMap(({ contents }) => contents)
        .map((item) => (item as vscode.MarkdownString).value).join(),
      items: items.map((item) => related.getTreeItem(item)),
    };
  };
  await vscode.window.showTextDocument(document);
  const before = await read();
  deepStrictEqual(before.hints, ['舊名字', '舊名字']);
  match(before.hover, /舊名字/);
  deepStrictEqual(before.items.map(({ label }) => label), ['舊名字']);

  // Rename without saving. Only the display changes, and the link text gets a hint as well.
  const source = await vscode.workspace.openTextDocument(actor.path);
  const rename = new vscode.WorkspaceEdit();
  const start = source.positionAt(source.getText().indexOf('舊名字'));
  rename.replace(source.uri, new vscode.Range(start, start.translate(0, 3)), '新名字');
  await vscode.workspace.applyEdit(rename);
  const after = await read();
  deepStrictEqual(after.hints, ['新名字', '新名字', '新名字']);
  match(after.hover, /新名字/);
  match(after.hover, new RegExp(actor.id + '\\.md'));
  deepStrictEqual(after.items.map(({ label }) => label), ['新名字']);
  strictEqual(document.getText(), text);
  strictEqual(document.isDirty, false);
  strictEqual(readFileSync(event.path, 'utf8'), text);

  const { command } = after.items[0]!;
  await vscode.commands.executeCommand(command!.command, ...command!.arguments!);
  strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, actor.path);
  await source.save();
  await vscode.commands.executeCommand('worldbook.related.focus');
}

/** Accepts the item at a position of the picker that a command opens. */
async function acceptItem(command: string, position: number): Promise<void> {
  let isDone = false;
  const result = vscode.commands.executeCommand('worldbook.' + command);
  void result.then(() => { isDone = true; }, () => { isDone = true; });
  await new Promise((done) => setTimeout(done, 500));
  for (let step = 0; step < position; step++) {
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
  }
  for (let attempt = 0; attempt < 20 && !isDone; attempt++) {
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await new Promise((done) => setTimeout(done, 100));
  }
  strictEqual(isDone, true, command);
}

async function checkBackground(root: string, { background }: WorldbookViews): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0]!;
  const write = (path: string, fields: string, body: string) => {
    const file = join(root, path);
    writeFileSync(file, '---\n' + fields + '\n---\n\n' + body + '\n');
    return vscode.Uri.file(file);
  };
  write('notes/lore/facts/fct_tide.md', 'id: fct_tide\ntype: fact\nstatus: spec\n' +
    'name_zh_tw: 潮汐規則\nkeywords: [潮汐鐘]\nsummary: 漲潮時鐘會倒轉', '漲潮時鐘會倒轉。');
  write('notes/lore/facts/fct_secret.md', 'id: fct_secret\ntype: fact\nstatus: spec\n' +
    'name_zh_tw: 鐘匠身世\nkeywords: [潮汐鐘]\nexternal_use: forbidden', 'WB_HOST_NO_EXPORT');
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  const diary = vscode.Uri.file(join(root, 'notes', '場景.md'));
  writeFileSync(diary.fsPath, '第一段沒有線索。\n\n她停下潮汐鐘。\n');

  const nodes = async () => (await background.getChildren()).flatMap((node) =>
    node.kind === 'group' ? node.children : [node]);
  const states = async () => Object.fromEntries((await nodes()).flatMap((node) =>
    node.kind === 'entry'
      ? [[node.item.entry.id, background.getTreeItem(node).contextValue]] : []));
  const waitFor = async (expected: Record<string, string>) => {
    const deadline = Date.now() + 5000;
    while (JSON.stringify(await states()) !== JSON.stringify(expected) && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 50));
    }
    deepStrictEqual(await states(), expected);
  };
  const entryNode = async (id: string) => (await nodes()).find((node) =>
    node.kind === 'entry' && node.item.entry.id === id);

  // The paragraph at the cursor decides, without selecting anything.
  await vscode.window.showTextDocument(diary, { selection: new vscode.Range(0, 0, 0, 0) });
  await waitFor({});
  await vscode.window.showTextDocument(diary, { selection: new vscode.Range(2, 0, 2, 0) });
  await waitFor({ fct_tide: 'included', fct_secret: 'omittedForbidden' });

  // Pinning a forbidden entry changes nothing. Requiring it is reported as a problem.
  await vscode.commands.executeCommand('worldbook.contextPin', await entryNode('fct_secret'));
  deepStrictEqual(await states(), { fct_tide: 'included', fct_secret: 'omittedPinnedForbidden' });
  // Every pin stays in one place, so that it can be undone even when it had no effect.
  await vscode.commands.executeCommand('worldbook.contextPin', await entryNode('fct_tide'));
  const groups = async () => (await background.getChildren()).flatMap((node) =>
    node.kind === 'group'
      ? [node.children.flatMap((child) => child.kind === 'entry' ? [child.item.entry.id] : [])] : []);
  deepStrictEqual(await groups(), [['fct_tide', 'fct_secret']]);
  await vscode.commands.executeCommand('worldbook.contextUnpin', await entryNode('fct_tide'));
  deepStrictEqual(await groups(), [['fct_secret'], ['fct_tide']]);
  // One group with an icon would make VS Code indent the settings, so they would jump on each pin.
  strictEqual((await background.getChildren()).some((node) =>
    node.kind === 'group' && background.getTreeItem(node).iconPath !== undefined), false);
  await vscode.commands.executeCommand('worldbook.contextRequire', await entryNode('fct_secret'));
  strictEqual((await background.getSnapshot())!.result.blockers[0]!.code, 'required-blocked');
  await vscode.commands.executeCommand('worldbook.previewContext');
  const preview = await vscode.workspace.openTextDocument(background.getPreviewUri(folder));
  match(preview.getText(), /潮汐規則[^]*漲潮時鐘會倒轉/);
  strictEqual(/鐘匠|NO_EXPORT|fct_/.test(preview.getText()), false);
  strictEqual(preview.isDirty, false);
  // Moving to the preview keeps the scene that was scanned.
  deepStrictEqual(await states(), { fct_tide: 'included', fct_secret: 'omittedForbidden' });

  await vscode.commands.executeCommand('worldbook.contextExclude', await entryNode('fct_tide'));
  deepStrictEqual(await states(), { fct_secret: 'omittedForbidden', fct_tide: 'omitted' });
  await vscode.commands.executeCommand('worldbook.contextClearChoice', await entryNode('fct_tide'));
  await vscode.commands.executeCommand('worldbook.contextClearChoice',
    await entryNode('fct_secret'));
  await acceptItem('contextMode', 2);
  strictEqual(background.getTask(folder).mode, 'free-ideas');
  await acceptItem('contextSettings', 1);
  deepStrictEqual(background.getTask(folder).overrides, { matchText: false });
  // Without the text, nothing leads to the entries of this paragraph.
  deepStrictEqual(await states(), {});
  await acceptItem('contextSettings', 1);
  deepStrictEqual(background.getTask(folder).overrides, { matchText: true });
  deepStrictEqual(await states(), { fct_tide: 'included', fct_secret: 'omittedForbidden' });
  // The list of layers opens next, with its first item selected.
  await acceptItem('contextSettings', 0);
  deepStrictEqual(background.getTask(folder).overrides, { matchText: true, depth: 0 });
  const labels = (await nodes()).map((node) => background.getTreeItem(node).description);
  strictEqual(labels.includes(vscode.env.language === 'zh-tw' ? '自由發想' : 'Free ideas'), true);

  // A mode of the project follows the built-in ones. Without it, the task falls back.
  const configPath = join(root, '.worldbook/config.yaml');
  const config = readFileSync(configPath, 'utf8');
  const previous = background.getTask(folder);
  const settings = async () => (await nodes()).map((node) => background.getTreeItem(node));
  writeFileSync(configPath, config +
    '\ncontext:\n  modes:\n    refine:\n      label: 潤飾\n      instruction: 只改語氣。\n');
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  await acceptItem('contextMode', 3);
  strictEqual(background.getTask(folder).mode, 'refine');
  const shown = (await settings()).map(({ description }) => description);
  strictEqual(shown.includes('潤飾') && shown.includes('只改語氣。'), true);
  writeFileSync(configPath, config);
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  strictEqual((await settings()).some(({ label }) => String(label).includes('"refine"') ||
    String(label).includes('「refine」')), true);
  strictEqual((await background.getSnapshot())!.result.modeInstruction, undefined);
  await background.setTask(folder, previous);

  await vscode.commands.executeCommand('worldbook.contextImages',
    vscode.Uri.file(join(root, '..', 'outside.png')));
  deepStrictEqual(background.getTask(folder).attachments, []);

  const tide = await vscode.window.showTextDocument(
    vscode.Uri.file(join(root, 'notes/lore/facts/fct_tide.md')));
  await vscode.commands.executeCommand('worldbook.confirmSummary');
  match(tide.document.getText(), /\nsummary: 漲潮時鐘會倒轉\nsummary_hash: sha256-[0-9a-f]{16}\n---/);
  await tide.document.save();
}

async function checkHandoff(root: string, views: WorldbookViews): Promise<void> {
  const { background, handoff } = views;
  const folder = vscode.workspace.workspaceFolders![0]!;
  const outside = join(root, '..', 'exports');
  mkdirSync(outside);
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  writeFileSync(join(root, 'notes', '立繪.png'), image);
  writeFileSync(join(root, 'notes', '草圖.png'), image);
  await vscode.window.showTextDocument(vscode.Uri.file(join(root, 'notes', '場景.md')),
    { selection: new vscode.Range(2, 0, 2, 0) });
  background.settle();
  const task = { ...background.getTask(folder), attachments: ['notes/立繪.png', 'notes/草圖.png'] };
  await background.setTask(folder, task);
  const deadline = Date.now() + 5000;
  while (!(await background.getSnapshot())!.result.items.length && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  const asked: string[] = [];
  const answers = (change: Partial<HandoffPrompts> = {}): HandoffPrompts => ({
    confirm: async (_, detail) => { asked.push(detail); return true; },
    chooseFolder: async () => outside,
    includeImage: async (path) => path.includes('立繪'),
    ...change,
  });
  const preview = await background.provideTextDocumentContent(background.getPreviewUri(folder));

  strictEqual(await handoff.copy(answers()), true);
  strictEqual(await vscode.env.clipboard.readText(), preview);
  match(asked[0]!, /潮汐規則/);
  strictEqual(/鐘匠|NO_EXPORT/.test(asked[0]!), false);

  // Every refusal leaves the folder empty.
  const refusals: Partial<HandoffPrompts>[] = [
    { confirm: async () => false },
    { chooseFolder: async () => undefined },
    { chooseFolder: async () => join(root, 'notes') },
    { includeImage: async () => undefined },
    { confirm: async () => {
      await background.setTask(folder, { ...task, instruction: '確認後才改' });
      return true;
    } },
  ];
  for (const change of refusals) {
    strictEqual(await handoff.export(answers(change)), undefined);
    await background.setTask(folder, task);
  }
  await background.setTask(folder, { ...task, required: ['fct_secret'] });
  strictEqual(await handoff.export(answers()), undefined);
  await background.setTask(folder, { ...task, attachments: ['notes/不存在.png'] });
  strictEqual(await handoff.export(answers({ includeImage: async () => true })), undefined);
  deepStrictEqual(readdirSync(outside), []);
  await background.setTask(folder, task);

  const target = await handoff.export(answers());
  ok(target);
  const files = readdirSync(target, { recursive: true }).map(String).sort();
  deepStrictEqual(files.map((file) => file.replaceAll('\\', '/')),
    ['attachments', 'attachments/image-1.png', 'sources.json', 'task.md']);
  const text = readFileSync(join(target, 'task.md'), 'utf8');
  strictEqual(text.startsWith(preview), true);
  deepStrictEqual(readFileSync(join(target, 'attachments/image-1.png')), image);
  const everything = target + files.join() + text + readFileSync(join(target, 'sources.json'), 'utf8');
  strictEqual(/鐘匠|NO_EXPORT|fct_secret|立繪|草圖/.test(everything), false, everything);
  await background.setTask(folder, { ...task, attachments: [] });
}

async function checkProposal(root: string, { background }: WorldbookViews): Promise<void> {
  const before = (await background.getSnapshot())!;
  const reply = '---\nid: fct_tide\ntype: fact\n---\n\n潮汐規則其實是鐘匠的謊言。';
  const paths: string[] = [];
  for (const text of [undefined, reply]) {
    await vscode.env.clipboard.writeText(reply);
    paths.push((await vscode.commands.executeCommand<string>('worldbook.saveProposal', text))!);
  }
  strictEqual(new Set(paths).size, 2);
  for (const path of paths) {
    match(relative(root, path).replaceAll('\\', '/'), /^notes\/proposals\/\d{8}-\d{6}(?:-2)?\.md$/);
    strictEqual(readFileSync(path, 'utf8').endsWith('\n\n' + reply + '\n'), true);
  }
  // Unsaved edits of an open proposal stay out as well.
  const editor = vscode.window.activeTextEditor!;
  await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), reply + '\n'));
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  const after = (await background.getSnapshot())!;
  deepStrictEqual(after.index.entries.map(({ path }) => path),
    before.index.entries.map(({ path }) => path));
  strictEqual(after.index.entries.some(({ body }) => body.includes('謊言')), false);
  deepStrictEqual(vscode.languages.getDiagnostics(vscode.Uri.file(paths[1]!)), []);
  await editor.document.save();
}

async function checkGuide(): Promise<void> {
  const { extensionUri } = vscode.extensions.getExtension('ZetsuBouKyo.worldbook')!;
  for (const file of ['guide.md', 'format.md']) {
    const text = readFileSync(vscode.Uri.joinPath(extensionUri, 'docs', file).fsPath, 'utf8');
    // The package has no other pages, so every link has to stay inside these two.
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      match(target!, /^(?:(?:guide|format)\.md(?:#.+)?|#.+)$/);
    }
  }
  await vscode.commands.executeCommand('worldbook.openGuide');
  const deadline = Date.now() + 15000;
  const isOpen = () => vscode.window.tabGroups.all.some(({ tabs }) =>
    tabs.some(({ label }) => label.includes('guide.md')));
  while (!isOpen() && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  strictEqual(isOpen(), true, 'open tabs: ' + vscode.window.tabGroups.all.flatMap(({ tabs }) =>
    tabs.map(({ label }) => label)).join());
}

async function checkSearch(): Promise<void> {
  // The editor closes pickers when its window loses focus, which other programs can cause.
  await vscode.workspace.getConfiguration('workbench.quickOpen')
    .update('closeOnFocusLost', false, vscode.ConfigurationTarget.Global);
  const create = (name: string) => vscode.commands.executeCommand<CreatedEntry>(
    'worldbook.createEntry', { type: 'character', name });
  const twins = [await create('雪'), await create('雪')];
  const other = await create('守門人');
  const document = await vscode.workspace.openTextDocument(other.path);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(1, 0),
    'aliases: [雪中客]\nformer_names: [燈塔看守]\nname_en: Gatekeeper\n');
  await vscode.workspace.applyEdit(edit);
  strictEqual(await document.save(), true);
  const sources = [...twins, other].map(({ path }) => readFileSync(path, 'utf8'));

  for (const query of ['守門人', '雪中客', '燈塔看守', other.id]) {
    await vscode.window.showTextDocument(vscode.Uri.file(twins[0]!.path));
    strictEqual((await searchAndOpen(query))?.id, other.id, query);
    strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, other.path);
  }
  // A key becomes searchable as soon as the configuration lists it, without a reload.
  await vscode.window.showTextDocument(document);
  strictEqual(await searchAndOpen('gatekeeper'), undefined);
  const config = join(vscode.workspace.workspaceFolders![0]!.uri.fsPath, '.worldbook/config.yaml');
  writeFileSync(config, readFileSync(config, 'utf8')
    .replace(/^name_field: .+$/m, '$&\nsearch_fields: [name_en]'));
  const deadline = Date.now() + 15000;
  let named = await searchAndOpen('gatekeeper');
  while (!named && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 100));
    named = await searchAndOpen('gatekeeper');
  }
  strictEqual(named?.id, other.id);
  // Both entries with the same name can be reached from the list.
  const opened = [await searchAndOpen('雪', 0), await searchAndOpen('雪', 1)];
  deepStrictEqual(opened.map((entry) => entry?.id).sort(), twins.map(({ id }) => id).sort());
  strictEqual(await searchAndOpen('不存在的人'), undefined);
  deepStrictEqual([...twins, other].map(({ path }) => readFileSync(path, 'utf8')), sources);
}

/** One handoff may include a secret, after which it is forbidden again. */
async function checkAllowance(root: string, views: WorldbookViews): Promise<void> {
  const { background, handoff } = views;
  const folder = vscode.workspace.workspaceFolders![0]!;
  const twin = join(root, 'notes/lore/facts/fct_twin.md');
  const secret = join(root, 'notes/lore/facts/fct_secret.md');
  const [source, stored] = [readFileSync(secret, 'utf8'), background.getTask(folder)];
  const sentence = '鐘匠其實是上一任鎮長的女兒';
  writeFileSync(secret, source + sentence + '。\n');
  writeFileSync(twin, '---\nid: fct_twin\ntype: fact\nstatus: spec\nname_zh_tw: 鎮長的女兒\n' +
    'external_use: forbidden\n---\n\n' + sentence + '。\n');
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
  const find = async (id: string) => (await background.getChildren()).flatMap((node) =>
    node.kind === 'group' ? node.children : []).find((node) =>
    node.kind === 'entry' && node.item.entry.id === id);
  const stateOf = async (id: string) => {
    const node = await find(id);
    return node && background.getTreeItem(node).contextValue;
  };
  const asked: [string, string][] = [];
  const copy = (answer: boolean) => handoff.copy({
    confirm: async (_, detail, action) => { asked.push([detail, action]); return answer; },
    chooseFolder: async () => undefined, includeImage: async () => false,
  });

  strictEqual(await stateOf('fct_secret'), 'omittedForbidden');
  await vscode.commands.executeCommand('worldbook.contextAllowOnce', await find('fct_secret'));
  strictEqual(await stateOf('fct_secret'), 'allowed');
  deepStrictEqual(background.getTask(folder), stored);
  // Another secret with the same words still stops the handoff.
  await vscode.env.clipboard.writeText('before');
  strictEqual(await copy(true), false);
  strictEqual(asked.length, 0);
  await vscode.commands.executeCommand('worldbook.contextAllowOnce', await find('fct_twin') ??
    { item: { entry: { id: 'fct_twin' } } });
  await vscode.commands.executeCommand('worldbook.contextDisallow', await find('fct_twin'));
  strictEqual(await copy(true), false);
  rmSync(twin);
  await vscode.commands.executeCommand('worldbook.rebuildIndex');

  // Cancelling keeps the permission, and handing over ends it.
  strictEqual(await copy(false), false);
  strictEqual(await vscode.env.clipboard.readText(), 'before');
  strictEqual(await stateOf('fct_secret'), 'allowed');
  strictEqual(await copy(true), true);
  strictEqual((await vscode.env.clipboard.readText()).includes(sentence), true);
  match(asked[1]![0], /鐘匠身世/);
  match(asked[1]![1], vscode.env.language === 'zh-tw' ? /1 個禁止外送/ : /1 forbidden entries anyway/);
  strictEqual(await stateOf('fct_secret'), 'omittedForbidden');
  strictEqual(await copy(true), true);
  strictEqual((await vscode.env.clipboard.readText()).includes(sentence), false);

  // A reply is saved after the handoff, and its record still names the entry.
  background.setAllowed(folder, 'fct_secret', true);
  strictEqual(await copy(true), true);
  const proposal = (await vscode.commands.executeCommand<string>('worldbook.saveProposal', '回覆'))!;
  match(readFileSync(proposal, 'utf8'), /fct_secret: sha256-/);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  rmSync(proposal);
  writeFileSync(secret, source);
  await vscode.commands.executeCommand('worldbook.rebuildIndex');
}


export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('ZetsuBouKyo.worldbook');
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
  strictEqual((await initialize()).created, 10);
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
  await checkLiveDiagnostics(root, actor);
  await checkSectionLinks(root);
  await checkTyping(root);
  const rebuild = () => vscode.commands.executeCommand('worldbook.rebuildIndex');
  deepStrictEqual(await rebuild(), { entries: 3, problemFiles: 0 });
  const damaged = join(root, 'notes/lore/facts/damaged.md');
  writeFileSync(damaged, '---\nid: [\n---\n');
  deepStrictEqual(await rebuild(), { entries: 3, problemFiles: 1 });
  await checkSearch();
  await checkCharacterIdea();
  await checkCharacterSource(root);
  await checkUndeclaredIds();
  await checkNamesFollowRename(extension.exports as WorldbookViews);
  await checkBackground(root, extension.exports as WorldbookViews);
  await checkHandoff(root, extension.exports as WorldbookViews);
  await checkAllowance(root, extension.exports as WorldbookViews);
  await checkProposal(root, extension.exports as WorldbookViews);
  await checkGuide();
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
