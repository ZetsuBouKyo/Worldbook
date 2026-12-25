import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { cleanReplyFormat } from '../../src/core/reply-format';
import { buildHandoff, findLeaks } from '../../src/export/handoff';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const load = async (name: string) =>
  (await new ProjectIndexes().get(join('tests/fixtures', name)))!;

function extend(index: ProjectIndex, id: string, fields: string, body: string): ProjectIndex {
  const { config } = index;
  const text = `---\nid: ${id}\ntype: fact\nstatus: spec\n${fields}\n---\n\n${body}\n`;
  return buildProjectIndex('root', config,
    [...index.entries.map((entry) => ({ path: entry.path, entry, diagnostics: [] })),
      parseEntryFile({ path: id + '.md', text }, config)]);
}

function handOver(index: ProjectIndex, change: Partial<ContextTask> = {}, images: string[] = []) {
  const task = { ...createTask(), ...change };
  const handoff = buildHandoff(
    index, task, buildContext(index, task, { text: '紅色信封' }), images);
  return { handoff, kinds: findLeaks(index, handoff).map(({ kind }) => kind) };
}

test('red envelope handoff lists its sources without anything forbidden', async () => {
  for (const [name, event] of [
    ['fog-harbor', 'evt_n7d4k2q9w3xp'], ['star-harbor', 'evt_r2n8v7f4s5k9'],
  ] as const) {
    const { handoff, kinds } = handOver(await load(name), { instruction: '寫重逢' });
    deepStrictEqual(kinds, []);
    const all = JSON.stringify(handoff);
    strictEqual(/NO_EXPORT|信件的來歷|fct_|forbidden|notes\//.test(all), false, all);
    const { sources } = JSON.parse(handoff.sources) as {
      sources: { id: string; name: string; reasons: string[]; version: string }[];
    };
    const source = sources.find(({ id }) => id === event)!;
    deepStrictEqual(source.reasons.includes('keyword'), true);
    ok(source.version.startsWith('sha256-') && handoff.task.includes('### ' + source.name));
    strictEqual(sources.length, handoff.task.match(/^### /gm)!.length);
  }
});

test('stops copied secrets wherever they were pasted', async () => {
  const index = await load('fog-harbor');
  const secret = '港務長替他抹去了 *登船紀錄*';
  deepStrictEqual(handOver(index, { instruction: '注意：' + secret }).kinds, ['text']);
  // Ordinary words shared with a secret do not stop the handoff.
  deepStrictEqual(handOver(index, { instruction: '寫港務長與登船紀錄' }).kinds, []);
  deepStrictEqual(handOver(index, {
    instruction: '弟弟搭上了沒有登記的郵船，\n港務長替他抹去了 *登船紀錄*',
  }).kinds, ['text']);
  deepStrictEqual(handOver(index, { instruction: '見 fct_k3n6d2m7x9qr' }).kinds, ['id']);
  const copied = extend(index, 'fct_copy',
    'name_zh_tw: 筆記\nkeywords: [紅色信封]\nsummary: 測試標記：`WB_P1_FOG_NO_EXPORT`',
    '傳聞說，弟弟搭上了沒有登記的郵船，港務長替他抹去了登船紀錄。');
  deepStrictEqual(handOver(copied).kinds, ['text']);
  const quoted = extend(index, 'fct_copy', 'name_zh_tw: 筆記\nkeywords: [紅色信封]',
    '傳聞：\n\n弟弟搭上了沒有登記的郵船，港務長替他抹去了登船紀錄。');
  deepStrictEqual(handOver(quoted).kinds, ['text']);
  const named = extend(index, 'fct_copy', 'name_zh_tw: 筆記\nkeywords: [紅色信封]',
    '下一章再談信件的來歷。');
  deepStrictEqual(handOver(named).kinds, ['name']);
});

test('images get neutral names, and images of forbidden entries are recognized', async () => {
  const index = extend(await load('fog-harbor'), 'fct_img',
    'name_zh_tw: 真容\nexternal_use: forbidden', '![](../../assets/%E7%9C%9F%E5%AE%B9.png)');
  const { handoff, kinds } = handOver(index, {}, ['notes/assets/兇手是港務長.PNG', 'b.jpg']);
  deepStrictEqual(handoff.images.map(({ target }) => target),
    ['attachments/image-1.png', 'attachments/image-2.jpg']);
  strictEqual(/兇手|notes\/|b\.jpg/.test(handoff.task + handoff.sources), false);
  ok(handoff.task.includes('- attachments/image-1.png'));
  deepStrictEqual(kinds, []);
  deepStrictEqual(handOver(index, {}, ['notes/assets/真容.png']).kinds, ['image']);
});

test('stops names of forbidden entries kept in search fields', async () => {
  const base = await load('fog-harbor');
  const index = extend({ ...base, config: { ...base.config, searchFields: ['name_en'] } },
    'fct_en', 'name_zh_tw: 真容\nname_en: True Face\nexternal_use: forbidden', '沒有人見過。');
  const task = { ...createTask(), instruction: 'Mention the true face.' };
  const result = buildContext(index, task, { text: '紅色信封' });
  deepStrictEqual(result.blockers.map(({ code }) => code), ['instruction-mentions-forbidden']);
  deepStrictEqual(findLeaks(index, buildHandoff(index, task, result, [])).map(({ kind }) => kind),
    ['name']);
});

test('the reply format of the author joins the output, and is checked like the rest', async () => {
  const index = (await new ProjectIndexes().get('tests/fixtures/fog-harbor'))!;
  const task = createTask('new-character');
  const secret = index.entries.find(({ externalUse }) => externalUse === 'forbidden')!;
  const build = (text: string, format: string) => {
    const replyFormat = cleanReplyFormat(format);
    const result = buildContext(index, task, { text }, replyFormat);
    return { result, handoff: buildHandoff(index, task, result, [], replyFormat) };
  };
  const { handoff, result } = build('紅色信封', '\uFEFF<!-- 給自己 -->\r\n逐項回覆。\r\n');
  ok(handoff.task.endsWith('\n\n# 回覆格式\n\n逐項回覆。\n'));
  ok(result.tokens.instruction > 0);
  strictEqual(build('紅色信封', '<!-- 只有註解 -->').handoff.task.includes('回覆格式'), false);
  // Without background there is nothing to hand over, whatever the format says.
  strictEqual(build('', '逐項回覆。').handoff.task, '');
  deepStrictEqual(build('紅色信封', '別提' + secret.name).result.blockers.map(({ code }) => code),
    ['instruction-mentions-forbidden']);
  ok(findLeaks(index, build('紅色信封', secret.id).handoff).some(({ kind }) => kind === 'id'));
  ok(cleanReplyFormat(readFileSync('templates/reply-format.md', 'utf8')).startsWith('請依下列四類'));
});
