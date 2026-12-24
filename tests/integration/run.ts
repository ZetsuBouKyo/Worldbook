import { strictEqual } from 'node:assert';
import { execFile } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

function findEditor(): string {
  const configured = process.env.VSCODE_EXECUTABLE_PATH;
  const candidates = configured
    ? [configured]
    : [
        process.env.LOCALAPPDATA &&
          join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe'),
        '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
        '/usr/share/code/code',
      ];
  const executable = candidates.find((path) => path && existsSync(path));
  if (!executable) {
    throw new Error('Set VSCODE_EXECUTABLE_PATH to the desktop VS Code executable.');
  }
  return executable;
}

const languageProfile = process.env.WORLDBOOK_TEST_ZH_TW_DIR;

/** Runs one compiled test file in an isolated host, on the workspace that `prepare` returns. */
async function runInHost(
  file: string,
  locale: string,
  prepare: (profile: string) => string,
  extra: NodeJS.ProcessEnv = {},
): Promise<void> {
  const executable = findEditor();
  const profile = mkdtempSync(join(tmpdir(), 'worldbook-test-'));
  const result = join(profile, 'activation.txt');
  try {
    const project = prepare(profile);
    const data = locale === 'zh-tw' && languageProfile ? resolve(languageProfile) : profile;
    const args = [
      `--locale=${locale}`,
      `--user-data-dir=${join(data, 'user')}`,
      `--extensions-dir=${join(data, 'extensions')}`,
      `--extensionDevelopmentPath=${resolve(__dirname, '../../..')}`,
      `--extensionTestsPath=${join(__dirname, file)}`,
      '--disable-extensions',
      '--disable-updates',
      '--disable-telemetry',
      '--skip-welcome',
      '--skip-release-notes',
      project,
    ];
    const env: NodeJS.ProcessEnv = {
      ...process.env, ...extra, WORLDBOOK_TEST_RESULT: result,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(executable, args, { env, windowsHide: true, timeout: 60000 });
    // A successful process exit alone does not prove the host executed the test.
    strictEqual(readFileSync(result, 'utf8'), locale);
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

for (const locale of languageProfile ? ['en', 'zh-tw'] : ['en']) {
  test(`activate, initialize and create entries in VS Code (${locale})`, () =>
    runInHost('activation.test.js', locale, (profile) => {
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
    await runInHost('memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '1' });
    await runInHost('memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '2' });
  } finally {
    rmSync(shared, { recursive: true, force: true, maxRetries: 5 });
  }
});

for (const roots of [['fog-harbor', 'star-harbor'], ['star-harbor', 'fog-harbor']]) {
  test(`keep both P1 projects separate with ${roots[0]} first`, () =>
    runInHost('multi-root.test.js', 'en', (profile) => {
      for (const root of roots) {
        cpSync(join('tests/fixtures', root), join(profile, root), { recursive: true });
      }
      const workspace = join(profile, 'p1.code-workspace');
      writeFileSync(workspace, JSON.stringify({ folders: roots.map((path) => ({ path })) }));
      return workspace;
    }, { WORLDBOOK_TEST_ROOTS: roots.join() }));
}
