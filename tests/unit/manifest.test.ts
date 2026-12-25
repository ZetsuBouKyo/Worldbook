import { ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

interface Manifest {
  contributes: {
    commands: { command: string; icon?: string }[];
    menus: Record<string, { command: string; when?: string; group?: string }[]>;
  };
}

const { commands, menus } =
  (JSON.parse(readFileSync('package.json', 'utf8')) as Manifest).contributes;

test('buttons in view titles have an icon', () => {
  for (const { command, group } of menus['view/title']!) {
    const found = commands.find((item) => item.command === command);
    ok(found, command);
    // Without an icon, VS Code writes out the whole title.
    ok(group !== 'navigation' || found.icon, command);
  }
});

test('a proposal can be saved from the list, also when it already has some', () => {
  // The link in the empty list disappears with the first proposal.
  strictEqual(menus['view/title']!.some(({ command, when }) =>
    command === 'worldbook.saveProposal' && when === 'view == worldbook.proposals'), true);
});
