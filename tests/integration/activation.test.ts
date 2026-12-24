import { ok, strictEqual } from 'node:assert';
import { writeFileSync } from 'node:fs';
import * as vscode from 'vscode';

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('worldbook-local.worldbook');
  ok(extension, 'Worldbook was not discovered');
  const result = await vscode.commands.executeCommand<string>('worldbook.showStatus');
  strictEqual(extension.isActive, true);
  const expected = vscode.env.language === 'zh-tw' ? '世界書已啟動。' : 'Worldbook is active.';
  strictEqual(result, expected);
  const report = process.env.WORLDBOOK_TEST_RESULT;
  ok(report);
  writeFileSync(report, vscode.env.language, { flag: 'wx' });
}
