import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { WorldbookViews } from '../../src/extension';
import type { TimelineContent } from '../../src/editor/timeline-page';

const EVENTS = 'notes/events/';
const WAKE = EVENTS + 'evt_9x4dk7t2qw5m.md';
const LETTER = EVENTS + 'evt_5k9tw3m7dq4x.md';
const GUEST = 'chr_2k6xw8m4tq7d';

const isTimeline = ({ input }: vscode.Tab) =>
  input instanceof vscode.TabInputWebview && input.viewType.endsWith('worldbook.timeline');
const findTabs = () => vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).filter(isTimeline);

/** Runs in the example about a loop. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  const extension = vscode.extensions.getExtension<WorldbookViews>('worldbook-local.worldbook')!;
  const { timeline } = await extension.activate();
  const open = (path: string) => vscode.window.showTextDocument(
    vscode.Uri.file(join(root, path)), { preview: false, viewColumn: vscode.ViewColumn.One });
  /** Newer updates replace older ones, so this asks until one is complete. */
  const until = async (check: (content: TimelineContent) => boolean, message: string) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const content = await timeline.refresh();
      if (content && check(content)) {
        return content;
      }
      ok(Date.now() < deadline, message);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const list = ({ sections }: TimelineContent) =>
    sections.map(({ title, cards }) => [title, cards.length]);

  // Nothing is read while the timeline is closed. Without an open file, one project is enough.
  strictEqual(await timeline.refresh(), undefined);
  await vscode.commands.executeCommand('worldbook.showTimeline');
  const first = await until(({ sections }) => sections.length > 0, 'no events were shown');
  deepStrictEqual(list(first), [['Connected events', 7], ['Order not decided', 2]]);
  deepStrictEqual([first.summary, first.current], ['9 of 9 events', '']);
  deepStrictEqual([first.characters.length, first.storylines.length], [4, 1]);
  // VS Code lists a new tab a moment after it is created.
  await until(() => findTabs().length === 1, 'the timeline has no tab');
  match(timeline.page!, /default-src 'none'; style-src 'nonce-/);

  // The open event is marked, and so are the events that nothing compares with it.
  const editor = await open(WAKE);
  const marked = await until(({ current }) => current === WAKE, 'the event was not marked');
  strictEqual(marked.undecided.length, 2);
  ok(marked.undecided.includes(LETTER));

  // Unsaved changes move an event.
  await open(LETTER);
  const letter = vscode.window.activeTextEditor!;
  const at = letter.document.positionAt(letter.document.getText().indexOf('participants:'));
  await letter.edit((edit) => edit.insert(at, 'after: [evt_8q2xd6w4mk9t]\n'));
  await until((content) => list(content)[0]![1] === 8, 'the event did not move');
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await until((content) => list(content)[0]![1] === 7, 'the event did not move back');

  // Filters keep the open event unmarked when they hide it, and unknown choices are dropped.
  const filtered = (await timeline.setFilter({ character: GUEST }))!;
  deepStrictEqual([list(filtered), filtered.character],
    [[['Connected events', 3], ['Order not decided', 1]], GUEST]);
  await open('notes/events/evt_3w7km5t9xq2d.md');
  await until(({ summary, current }) => !current && summary.includes('hidden by the filters'),
    'the hidden event was not reported');
  strictEqual((await timeline.setFilter({ character: 'chr_nobody' }))!.character, '');

  // A card opens its event in the column of the author, and only shown events can be opened.
  await timeline.openEvent('notes/characters/' + GUEST + '.md');
  await timeline.openEvent('../outside.md');
  ok(vscode.window.activeTextEditor!.document.uri.path.endsWith('evt_3w7km5t9xq2d.md'));
  await timeline.openEvent(WAKE);
  const active = vscode.window.activeTextEditor!;
  strictEqual(active.document.uri.toString(), editor.document.uri.toString());
  deepStrictEqual([active.viewColumn, active.selection.active.line], [vscode.ViewColumn.One, 1]);

  // The command shows the open panel again instead of adding another.
  await vscode.commands.executeCommand('worldbook.showTimeline');
  strictEqual(findTabs().length, 1);
  await vscode.window.tabGroups.close(findTabs());
  strictEqual(await timeline.refresh(), undefined);
  ok(vscode.workspace.textDocuments.every(({ isDirty }) => !isDirty));

  writeFileSync(process.env.WORLDBOOK_TEST_RESULT!, vscode.env.language);
}
