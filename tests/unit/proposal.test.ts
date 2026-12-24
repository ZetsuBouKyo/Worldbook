import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { searchEntries } from '../../src/core/entry-search';
import { renderProposal } from '../../src/core/proposal';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const CONFIG = `schema_version: 1
project_id: proposal-test
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: notes}
`;
const entry = (id: string, name: string) =>
  `---\nid: ${id}\ntype: character\nstatus: spec\ntitle: ${name}\n---\n\n${name}是港務長的私生子。\n`;

test('proposals never reach the index, search or background, whatever is excluded', async () => {
  for (const folder of ['notes/proposals', 'notes/Proposals', 'notes/proposals/rejected']) {
    const root = mkdtempSync(join(tmpdir(), 'worldbook-proposal-'));
    try {
      const write = (path: string, text: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      };
      write('.worldbook/config.yaml', CONFIG);
      write('notes/chr_real.md', entry('chr_real', '送信人'));
      // The reply reuses the ID of a settled entry, which must not count as a duplicate.
      write(folder + '/reply.md', entry('chr_real', '郵差之弟'));
      const indexes = new ProjectIndexes();
      const check = async () => {
        const index = (await indexes.get(root))!;
        deepStrictEqual(index.entries.map(({ path }) => path), ['notes/chr_real.md']);
        deepStrictEqual(index.problems, []);
        deepStrictEqual(searchEntries(index, '郵差之弟'), []);
        const result = buildContext(index, createTask(), { text: '郵差之弟遇見送信人' });
        deepStrictEqual(result.items.map(({ entry: item }) => item.name), ['送信人']);
      };
      await check();
      await indexes.update(root, [folder + '/reply.md']);
      await check();
      await indexes.rebuild(root);
      await check();
      // Moving the text out of the folder is the only way in, and it is the author's act.
      renameSync(join(root, folder, 'reply.md'), join(root, 'notes/adopted.md'));
      await indexes.update(root, ['notes/adopted.md', folder + '/reply.md']);
      strictEqual(searchEntries((await indexes.get(root))!, '郵差之弟').length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a proposal keeps the reply unchanged and records its task', () => {
  const reply = '---\nid: chr_x\n---\n\n弟弟其實是**私生子**。';
  const text = renderProposal('zh_tw', new Date(2026, 0, 5), reply + '\n\n', {
    mode: '自由發想', instruction: '提出弟弟的來歷\n保留送信經歷', sources: ['evt_a', 'chr_a'],
  });
  ok(text.startsWith('---\nproposal_status: pending\ncreated: 2026-01-05\n---\n'));
  ok(text.includes('> 提出弟弟的來歷\n> 保留送信經歷'));
  ok(text.includes('背景：evt_a, chr_a'));
  ok(text.endsWith('## 回覆原文\n\n' + reply + '\n'));
  strictEqual(/\p{Script=Han}/u.test(renderProposal('en', new Date(), 'Text', {
    mode: 'Free ideas', instruction: '', sources: [],
  })), false);
});
