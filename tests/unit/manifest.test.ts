import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

interface Manifest {
  contributes: {
    commands: { command: string; icon?: string }[];
    keybindings: { command: string; win?: string; linux?: string; when?: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[]>;
  };
}

const { commands, keybindings, menus } =
  (JSON.parse(readFileSync('package.json', 'utf8')) as Manifest).contributes;

test('buttons in view titles have an icon', () => {
  for (const { command, group } of menus['view/title']!) {
    const found = commands.find((item) => item.command === command);
    ok(found, command);
    // Without an icon, VS Code writes out the whole title.
    ok(group !== 'navigation' || found.icon, command);
  }
});

test('each entry of the background has one button, which pins or unpins it', () => {
  const listInline = (value: string) => menus['view/item/context']!.filter(({ when, group }) => {
    const pattern = /^view == worldbook\.context && viewItem =~ \/(.*)\/$/.exec(when!)?.[1];
    return pattern && group!.startsWith('inline') && new RegExp(pattern).test(value);
  }).map(({ command }) => command.replace('worldbook.context', ''));
  for (const state of ['included', 'omitted']) {
    deepStrictEqual(listInline(state), ['Pin', 'Exclude']);
    deepStrictEqual(listInline(state + 'Pinned'), ['Unpin', 'Exclude']);
    deepStrictEqual(listInline(state + 'Forbidden'), ['Pin', 'Exclude']);
    deepStrictEqual(listInline(state + 'PinnedForbidden'), ['Unpin', 'Exclude']);
  }
});

test('a proposal can be deleted at the end of its row', () => {
  const row = menus['view/item/context']!.filter(({ when, group }) =>
    when === 'view == worldbook.proposals && viewItem == proposal' && group!.startsWith('inline'));
  strictEqual(row.sort((a, b) => (a.group! < b.group! ? -1 : 1)).at(-1)!.command,
    'worldbook.deleteProposal');
});

test('a proposal can be saved from the list, also when it already has some', () => {
  // The link in the empty list disappears with the first proposal.
  strictEqual(menus['view/title']!.some(({ command, when }) =>
    command === 'worldbook.saveProposal' && when === 'view == worldbook.proposals'), true);
});

test('keys for the graph work only there, and are given for Windows as well', () => {
  deepStrictEqual(keybindings.map(({ command, win }) => [command, win]),
    [['worldbook.graphBack', 'alt+left'], ['worldbook.graphForward', 'alt+right']]);
  for (const { command, linux, when } of keybindings) {
    // Without a key for Windows, VS Code uses the one for Linux there.
    ok(linux, command);
    strictEqual(when, "activeWebviewPanelId == 'worldbook.relationGraph'");
  }
});
