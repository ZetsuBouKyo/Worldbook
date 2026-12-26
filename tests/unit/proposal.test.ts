import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { searchEntries } from '../../src/core/entry-search';
import {
  findMissingEntries, readProposal, renderProposal, writeProposal,
} from '../../src/core/proposal';
import type { ProposalItem } from '../../src/core/proposal';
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
    mode: '自由發想', instruction: '提出弟弟的來歷\n保留送信經歷', sources: { evt_a: 'sha256-1', chr_a: 'sha256-2' },
  });
  ok(text.startsWith('---\nproposal_status: pending\ncreated: 2026-01-05\nsources:\n  evt_a: sha256-1\n'));
  ok(text.includes('> 提出弟弟的來歷\n> 保留送信經歷'));
  ok(text.includes('背景：evt_a, chr_a'));
  ok(text.endsWith('## 回覆原文\n\n' + reply + '\n'));
  strictEqual(/\p{Script=Han}/u.test(renderProposal('en', new Date(), 'Text', {
    mode: 'Free ideas', instruction: '', sources: {},
  })), false);
});

test('decisions are kept in the front matter, and the reply below stays as it was', () => {
  const task = { mode: 'x', instruction: '', sources: { chr_a: 'sha256-1' } };
  const reply = '---\nproposal_status: fake\n---\n守夜人住在：燈塔 # 二樓\n第二行';
  const items: ProposalItem[] = [
    { kind: 'new', name: '守夜人', text: '守夜人住在：燈塔 # 二樓\n第二行' },
    { kind: 'change', target: 'chr_a', version: 'sha256-1', text: '- 改成「她」', decision: 'rejected' },
  ];
  for (const newline of ['\n', '\r\n']) {
    const text = renderProposal('zh_tw', new Date(2026, 0, 5), reply, task).replaceAll('\n', newline);
    deepStrictEqual(readProposal(text),
      { status: 'pending', items: [], sources: { chr_a: 'sha256-1' } });
    const { start, end, text: header } = writeProposal(text, { status: 'reviewed', items });
    const result = text.slice(0, start) + header + text.slice(end);
    deepStrictEqual(readProposal(result),
      { status: 'reviewed', items, sources: { chr_a: 'sha256-1' } });
    const bodyOf = (value: string) => value.slice(value.indexOf('# 待審提案'));
    strictEqual(bodyOf(result), bodyOf(text));
    strictEqual(newline === '\r\n' && /[^\r]\n/.test(result), false);
  }
  // A reply that the author saved by hand can start with the fields of an entry.
  const manual = '---\nid: chr_x\n---\n\n內容';
  const { start, end, text: header } = writeProposal(manual, { status: 'pending', items: [] });
  deepStrictEqual([start, end], [0, 0]);
  strictEqual(header + manual, '---\nproposal_status: pending\n---\n\n' + manual);
  strictEqual(readProposal('---\nproposal_status: pending\nitems: [{kind: x}]\n---\n'), undefined);
  strictEqual(readProposal('---\nproposal_status: [\n---\n'), undefined);
});

test('a decision keeps the fields and comments that the author added to a passage', () => {
  const text = [
    '---', 'proposal_status: pending', 'mood: 平靜', 'items:', '  # 先問過編輯',
    '  - kind: new', '    text: 守夜人 # 暫名', '    note: 我的筆記', '---', '', '守夜人', '',
  ].join('\n');
  const [item] = readProposal(text)!.items;
  const added: ProposalItem = { kind: 'assumption', text: '也許' };
  const { start, end, text: header } = writeProposal(text,
    { status: 'pending', items: [{ ...item!, decision: 'idea' }, added] });
  strictEqual(text.slice(0, start) + header + text.slice(end), text.replace('我的筆記\n',
    '我的筆記\n    decision: idea\n  - kind: assumption\n    text: 也許\n'));
});

test('names new entries that a passage needs and that are not adopted yet', () => {
  const items: ProposalItem[] = [
    { kind: 'new', name: '守夜人', text: '守夜人' },
    { kind: 'new', name: '燈會', text: '燈會', decision: 'adopted', entry: 'org_a' },
    { kind: 'new', name: '副手', text: '守夜人與燈會的副手' },
  ];
  deepStrictEqual(findMissingEntries(items, items[2]!), ['守夜人']);
  deepStrictEqual(findMissingEntries(items, items[0]!), []);
});
