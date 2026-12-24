import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { languageProfile, runInHost } from '../host';

for (const locale of languageProfile ? ['en', 'zh-tw'] : ['en']) {
  test(`activate, initialize and create entries in VS Code (${locale})`, () =>
    runInHost('integration/activation.test.js', locale, (profile) => {
      const project = join(profile, 'project');
      mkdirSync(project);
      return project;
    }));
}

test('keep a memo for each project after reopening with an empty profile', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'worldbook-reopen-'));
  try {
    const roots = ['fog-harbor', 'star-harbor'];
    for (const root of roots) {
      cpSync(join('tests/fixtures', root), join(shared, root), { recursive: true });
    }
    const workspace = join(shared, 'p1.code-workspace');
    writeFileSync(workspace, JSON.stringify({ folders: roots.map((path) => ({ path })) }));
    // Each host starts with new user data, so nothing survives except the project files.
    await runInHost('integration/memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '1' });
    await runInHost('integration/memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '2' });
  } finally {
    rmSync(shared, { recursive: true, force: true, maxRetries: 5 });
  }
});

for (const roots of [['fog-harbor', 'star-harbor'], ['star-harbor', 'fog-harbor']]) {
  test(`keep both P1 projects separate with ${roots[0]} first`, () =>
    runInHost('integration/multi-root.test.js', 'en', (profile) => {
      for (const root of roots) {
        cpSync(join('tests/fixtures', root), join(profile, root), { recursive: true });
      }
      const workspace = join(profile, 'p1.code-workspace');
      writeFileSync(workspace, JSON.stringify({ folders: roots.map((path) => ({ path })) }));
      return workspace;
    }, { WORLDBOOK_TEST_ROOTS: roots.join() }));
}
