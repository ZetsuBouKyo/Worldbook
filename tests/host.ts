import { strictEqual } from 'node:assert';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

export const languageProfile = process.env.WORLDBOOK_TEST_ZH_TW_DIR;

/** Set to an unpacked VSIX to test exactly what authors install. */
const extension = resolve(process.env.WORLDBOOK_TEST_EXTENSION_DIR ?? '.');

/** Runs one compiled file, relative to `tests`, in an isolated host, on the workspace that `prepare` returns. */
export async function runInHost(
  file: string,
  locale: string,
  prepare: (profile: string) => string,
  extra: NodeJS.ProcessEnv = {},
  timeout = 60000,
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
      `--extensionDevelopmentPath=${extension}`,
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
    await promisify(execFile)(executable, args, { env, windowsHide: true, timeout });
    // A successful process exit alone does not prove the host executed the test.
    strictEqual(readFileSync(result, 'utf8'), locale);
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
