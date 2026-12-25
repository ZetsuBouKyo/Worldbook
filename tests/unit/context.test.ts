import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import type { ContextResult } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { getParagraphAt } from '../../src/context/scan';
import { chooseEntry, createTask, getSettings, switchMode } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseEntry } from '../../src/core/entry-parser';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { confirmSummary, hashBody } from '../../src/core/summary-hash';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const config = parseProjectConfig(`schema_version: 1
project_id: context-test
language: zh_tw
name_field: title
types:
  country: {label: 國度, prefix: cty, directory: countries}
  character:
    label: 角色
    prefix: chr
    directory: characters
    references:
      home: {target: country}
      friends: {target: character, many: true}
  event:
    label: 事件
    prefix: evt
    directory: events
    references:
      participants: {target: character, many: true}
  fact:
    label: 事實
    prefix: fct
    directory: facts
    references:
      event: {target: event}
`);

/** Builds a project from `id: [fields, body]`. The prefix decides the type. */
function build(entries: Record<string, [string, string?]>): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(entries).map(([id, [fields, body]]) => {
    const type = config.types.find(({ prefix }) => id.startsWith(prefix + '_'))!.key;
    return parseEntryFile({
      path: id + '.md',
      text: `---\nid: ${id}\ntype: ${type}\n${fields}\n---\n\n# 標題\n\n${body ?? '內容' + id}\n`,
    }, config);
  }));
}

const spec = (title: string, more = '') => `title: ${title}\nstatus: spec\n${more}`.trimEnd();
const ids = (result: ContextResult) => result.items.map(({ entry }) => entry.id);
const causes = (result: ContextResult) =>
  Object.fromEntries(result.omitted.map(({ entry, cause }) => [entry.id, cause]));
const wide = (task: Partial<ContextTask> = {}): ContextTask => ({ ...createTask(), ...task });

test('modes switch their defaults, keep choices and accept overrides', () => {
  const task = wide({
    position: 'evt_a', instruction: '寫一場重逢', pinned: ['chr_a'], overrides: { depth: 0 },
  });
  strictEqual(getSettings(task, config).depth, 0);
  const chapter = switchMode(task, 'new-chapter');
  strictEqual(getSettings(chapter, config).depth, 1);
  deepStrictEqual([chapter.position, chapter.instruction, chapter.pinned],
    ['evt_a', '寫一場重逢', ['chr_a']]);
  const settings = (['new-character', 'new-chapter', 'free-ideas'] as const)
    .map((mode) => JSON.stringify(getSettings(createTask(mode), config)));
  strictEqual(new Set(settings).size, 3);

  const index = build({
    evt_a: [spec('退潮', 'participants: [chr_a]')], chr_a: [spec('阿潮')], chr_b: [spec('阿汐')],
  });
  const run = (mode: 'new-character' | 'free-ideas', overrides = {}) =>
    ids(buildContext(index, wide({ mode, overrides, position: 'evt_a' }), { text: '' }));
  deepStrictEqual(run('new-character'), ['evt_a', 'chr_a']);
  deepStrictEqual(run('free-ideas'), ['evt_a']);
  deepStrictEqual(run('free-ideas', { depth: 1 }), ['evt_a', 'chr_a']);
});

test('explains direct references and words found, and ends on circular relations', () => {
  const index = build({
    chr_a: [spec('送信人', 'friends: [chr_b]\naliases: [紅信使]')],
    chr_b: [spec('港務長', 'friends: [chr_a, chr_c]')],
    chr_c: [spec('遠親')],
    evt_a: [spec('退潮', 'keywords: [紅色信封]')],
  });
  const result = buildContext(index, wide(), { text: '紅信使收下紅色信封。' });
  const reasons = Object.fromEntries(result.items.map(({ entry, reasons: list }) =>
    [entry.id, list.map(({ kind, term, field, from }) => [kind, term ?? field, from?.id])]));
  deepStrictEqual(reasons, {
    evt_a: [['keyword', '紅色信封', undefined]],
    chr_a: [['alias', '紅信使', undefined]],
    chr_b: [['reference', 'friends', 'chr_a']],
  });
  strictEqual(new Set(ids(result)).size, result.items.length);
});

test('a name in the text does not bring in the entries that refer to it', () => {
  const index = build({
    cty_a: [spec('港口', 'keywords: [紅磚碼頭]')], chr_a: [spec('水手', 'home: cty_a')],
    chr_b: [spec('甲', 'home: cty_a')], chr_c: [spec('乙', 'friends: [chr_a]')],
  });
  const run = (text: string, task: Partial<ContextTask> = {}, currentPath?: string) =>
    ids(buildContext(index, wide(task), { text, currentPath })).sort();
  deepStrictEqual(run('她曾是港口的人'), ['cty_a']);
  // What the entry itself refers to still comes along.
  deepStrictEqual(run('她曾是水手'), ['chr_a', 'cty_a']);
  // A keyword, a link or the author's choice is not a coincidence.
  const residents = ['chr_a', 'chr_b', 'cty_a'];
  deepStrictEqual(run('走過紅磚碼頭'), residents);
  deepStrictEqual(run('回到港口 [[cty_a]]'), residents);
  deepStrictEqual(run('回到港口', { pinned: ['cty_a'] }), residents);
  deepStrictEqual(run('回到港口', {}, 'cty_a.md'), residents);

  // Without the text, only the author's choices and the present entry are left.
  const overrides = { matchText: false };
  deepStrictEqual(run('港口的水手 [[chr_c]]', { overrides }), []);
  deepStrictEqual(run('港口的水手', { overrides, pinned: ['chr_c'] }), ['chr_a', 'chr_c']);
});

test('further layers follow declared fields only, as P3, and end on circles', () => {
  const layered = parseProjectConfig(`schema_version: 1
project_id: layers
language: zh_tw
name_field: title
context: {depth: {new-chapter: 2}}
types:
  country: {label: 國度, prefix: cty, directory: countries, references: {chapters: {target: chapter, many: true, reading_order: true}, ruler: {target: character}}}
  chapter: {label: 篇章, prefix: chp, directory: chapters}
  character: {label: 角色, prefix: chr, directory: characters, references: {home: {target: country}}}
  relationship: {label: 關係, prefix: rel, directory: relationships, references: {from: {target: character}, to: {target: character}}}
`);
  const make = (entries: Record<string, [string, string?]>) => buildProjectIndex('root', layered,
    Object.entries(entries).map(([id, [fields, body = '內容']]) => parseEntryFile({
      path: id + '.md',
      text: `---\nid: ${id}\ntype: ${layered.types.find(({ prefix }) =>
        id.startsWith(prefix + '_'))!.key}\n${fields}\n---\n\n${body}\n`,
    }, layered)));
  const index = make({
    chr_a: [spec('送信人', 'home: cty_a')],
    rel_a: [spec('信任', 'from: chr_a\nto: chr_b')],
    chr_b: [spec('港務長', 'home: cty_b')],
    cty_a: [spec('霧港', 'chapters: [chp_a]\nruler: chr_ruler'), '[[chr_linked]]'],
    chr_ruler: [spec('城主', 'home: cty_a')],
    chr_resident: [spec('居民', 'home: cty_a')],
    chp_a: [spec('第一章')],
    chr_linked: [spec('連結')],
    cty_b: [spec('星港', 'ruler: chr_idea\nother: chr_undeclared')],
    chr_idea: ['title: 靈感\nstatus: idea'],
    chr_undeclared: [spec('未宣告')],
  });
  const run = (depth?: number, more: Partial<ContextTask> = {}) => buildContext(index, {
    ...createTask('new-chapter'), pinned: ['chr_a'],
    overrides: depth === undefined ? {} : { depth }, ...more,
  }, { text: '' });
  const list = (result: ContextResult) => Object.fromEntries(result.items.map((item) =>
    [item.entry.id, [item.distance, item.priority, ...item.via.map(({ id }) => id)]]));
  const direct = { chr_a: [0, 1], cty_a: [1, 1], rel_a: [1, 3] };
  deepStrictEqual(list(run(1)), direct);
  const second = { ...direct, chr_b: [2, 3, 'rel_a'], chr_ruler: [2, 3, 'cty_a'] };
  // The number comes from the configuration, and the task can replace it.
  deepStrictEqual(list(run()), second);
  deepStrictEqual(list(run(0)), { chr_a: [0, 1] });
  // A country is core background for this mode, but not from this far away.
  const third = { ...second, cty_b: [3, 3, 'rel_a', 'chr_b'] };
  deepStrictEqual(list(run(3)), third);
  const all = run(1e9);
  deepStrictEqual(list(all), { ...third, chr_idea: [4, 4, 'rel_a', 'chr_b', 'cty_b'] });
  strictEqual(new Set(ids(all)).size, all.items.length);
  // Its own reason decides again when the author or the text names the entry.
  const pinned = run(2, { pinned: ['chr_a', 'chr_b'] }).items
    .find(({ entry }) => entry.id === 'chr_b')!;
  deepStrictEqual([pinned.distance, pinned.priority, pinned.via], [0, 1, []]);
  const named = buildContext(index, { ...createTask('new-chapter'), pinned: ['chr_a'] },
    { text: '港務長來了' }).items.find(({ entry }) => entry.id === 'chr_b')!;
  deepStrictEqual([named.distance, named.priority], [0, 2]);

  // Self-references and references in a circle end as well.
  const circle = make({
    cty_a: [spec('甲', 'ruler: chr_a')], chr_a: [spec('乙', 'home: cty_a')],
    rel_a: [spec('自己', 'from: chr_a\nto: chr_a')],
  });
  deepStrictEqual(ids(buildContext(circle, {
    ...createTask(), pinned: ['cty_a'], overrides: { depth: 1e9 },
  }, { text: '' })).sort(), ['chr_a', 'cty_a']);
});

test('entries that the viewpoint character does not know lead nowhere', () => {
  const index = build({
    chr_a: [spec('送信人')], chr_b: [spec('港務長', 'known_by: [chr_a]')],
    evt_a: [spec('密會', 'participants: [chr_b]\nknown_by: [chr_b]')],
  });
  const run = (viewpoint?: string) =>
    buildContext(index, wide({ viewpoint }), { text: '密會之後' });
  deepStrictEqual(ids(run()), ['evt_a', 'chr_b']);
  deepStrictEqual(ids(run('chr_a')), ['chr_a']);
  deepStrictEqual(causes(run('chr_a')), { evt_a: 'not-known' });
});

test('short, nested and shared words do not become certain mentions', () => {
  const index = build({
    chr_snow: [spec('雪')], chr_ann: [spec('Ann')], cty_a: [spec('霧港')],
    chr_master: [spec('霧港港務長')], chr_x: [spec('阿明')], chr_y: [spec('阿明')],
  });
  const scan = (text: string) => buildContext(index, wide(), { text });
  deepStrictEqual(ids(scan('外面正在下雪，雪很大。')), []);
  deepStrictEqual(ids(scan('planning')), []);
  deepStrictEqual(ids(scan('Ann, wait')), ['chr_ann']);
  deepStrictEqual(ids(scan('霧港港務長來了')), ['chr_master']);
  deepStrictEqual(ids(scan('霧港港務長回到霧港')), ['cty_a', 'chr_master']);
  const shared = scan('阿明來了');
  strictEqual(shared.items.length, 2);
  ok(shared.items.every(({ notices, priority }) =>
    notices.includes('ambiguous-name') && priority === 3));
  strictEqual(getParagraphAt('一\n\n二甲\n二乙\n\n三', 5), '二甲\n二乙');
  strictEqual(getParagraphAt('一\r\n\r\n二甲', 6), '二甲');
});

test('no pin lifts an external limit, and required forbidden entries stop the handoff', () => {
  const index = build({
    fct_a: [spec('船難真相', 'external_use: forbidden\nevent: evt_a'), '兇手是港務長'],
    fct_typo: [spec('拼錯', 'external_use: forbiden'), '另一個秘密'],
    evt_a: [spec('退潮')], evt_old: ['title: 舊版\nstatus: deprecated'],
  });
  strictEqual(index.problems.some(({ path }) => path === 'fct_typo.md'), true);
  for (const choice of ['pinned', 'required'] as const) {
    const task = ['fct_a', 'fct_typo', 'evt_old'].reduce(
      (current, id) => chooseEntry(current, id, choice), wide({ position: 'evt_a' }));
    const result = buildContext(index, task, { text: '船難真相 [[fct_a#外貌]]', currentPath: 'fct_a.md' });
    deepStrictEqual(ids(result), ['evt_a']);
    deepStrictEqual(causes(result), {
      fct_a: 'external-forbidden', fct_typo: 'external-forbidden', evt_old: 'deprecated',
    });
    strictEqual(result.blockers.filter(({ code }) => code === 'required-blocked').length,
      choice === 'required' ? 3 : 0);
    const output = renderContext(result, task, 'zh_tw');
    strictEqual(/真相|秘密|兇手|拼錯|舊版|fct_/.test(output), false, output);
  }
  const leaking = buildContext(index, wide({ instruction: '別提船難真相' }), { text: '' });
  deepStrictEqual(leaking.blockers.map(({ code }) => code), ['instruction-mentions-forbidden']);
});

test('a character viewpoint keeps out what they do not know', () => {
  const index = build({
    chr_a: [spec('送信人')], chr_b: [spec('港務長')],
    fct_known: [spec('燈號', 'known_by: [chr_a]\nkeywords: [信號]')],
    fct_hidden: [spec('登船紀錄', 'known_by: [chr_b]\nkeywords: [信號]')],
    fct_open: [spec('潮汐表', 'keywords: [信號]')],
  });
  const scan = { text: '信號亮了' };
  const author = buildContext(index, wide(), scan);
  strictEqual(author.items.length, 3);
  const task = wide({ viewpoint: 'chr_a' });
  const view = buildContext(index, task, scan);
  deepStrictEqual(ids(view), ['chr_a', 'fct_known']);
  deepStrictEqual(causes(view), { fct_hidden: 'not-known', fct_open: 'knowledge-unrecorded' });
  // The author can add an unrecorded fact, but not one that others are known to keep.
  const pinned = buildContext(index,
    chooseEntry(chooseEntry(task, 'fct_open', 'pinned'), 'fct_hidden', 'pinned'), scan);
  deepStrictEqual(causes(pinned), { fct_hidden: 'not-known' });
  const open = pinned.items.find(({ entry }) => entry.id === 'fct_open')!;
  ok(open.notices.includes('knowledge-unrecorded'));
});

test('shared text drops guesses, comments, IDs and paths, and warns about secret names', () => {
  const body = [
    '第一段 [[chr_b|他]] 與 [[chr_b]]、[[chr_b#猜想]]、[[chr_b#外貌|她]]。<!-- 作者秘密 -->', '',
    '![立繪](../../私人/portrait.png) [日記](../日記.md#L3) [網站](https://example.com)', '',
    '## 猜想（未定案）', '', '- 兇手是他', '', '### 細節', '', '更多猜想', '',
    '## 空白小節', '', '## 外貌', '', '左手戴著手套，聽過船難真相。', '',
    '## Guesses', '', 'He did it.',
  ].join('\n');
  const index = build({
    chr_a: [spec('送信人'), body], chr_b: [spec('港務長')],
    fct_a: [spec('船難真相', 'external_use: forbidden')],
  });
  const task = wide({ mode: 'free-ideas', pinned: ['chr_a'] });
  const result = buildContext(index, task, { text: '' });
  strictEqual(renderContext(result, task, 'zh_tw'), [
    '# 背景資料', '## 人物與關係', '### 送信人', '第一段 他 與 港務長、港務長、她。',
    '立繪 日記 [網站](https://example.com)', '#### 外貌', '左手戴著手套，聽過船難真相。', '',
  ].join('\n\n').trimEnd() + '\n');
  ok(result.items[0]!.notices.includes('mentions-forbidden'));
});

test('output order never changes what is kept', () => {
  const long = '長'.repeat(60);
  const index = build({
    cty_a: [spec('霧港'), long], evt_a: [spec('退潮', 'participants: [chr_a, chr_b]'), long],
    chr_a: [spec('甲', 'home: cty_a'), long], chr_b: [spec('乙'), long],
  });
  const task = wide({ position: 'evt_a', pinned: ['cty_a'], overrides: { backgroundLimit: 210 } });
  const normal = buildContext(index, task, { text: '' });
  const reversed = buildContext(index,
    { ...task, sectionOrder: ['people', 'time', 'world', 'other'] }, { text: '' });
  deepStrictEqual(ids(normal), ['cty_a', 'evt_a', 'chr_a']);
  deepStrictEqual(ids(reversed), ['chr_a', 'evt_a', 'cty_a']);
  const kept = (result: ContextResult) =>
    result.items.map(({ entry, priority }) => entry.id + priority).sort();
  deepStrictEqual(kept(reversed), kept(normal));
  deepStrictEqual(causes(normal), { chr_b: 'over-budget' });
  deepStrictEqual(causes(reversed), causes(normal));
  deepStrictEqual(buildContext(index, task, { text: '' }), normal);

  const excluded = buildContext(index, chooseEntry(task, 'chr_a', 'excluded'), { text: '' });
  deepStrictEqual(causes(excluded), { chr_a: 'excluded' });
  const limited = buildContext(index, wide({
    position: 'evt_a', overrides: { candidateLimit: 1 },
  }), { text: '' });
  deepStrictEqual(causes(limited), { chr_b: 'candidate-limit' });
});

test('required text over the limit is reported and never cut', () => {
  const rule = '規則'.repeat(100);
  const index = build({ cty_a: [spec('霧港'), rule], chr_a: [spec('甲')] });
  const task = wide({ required: ['cty_a'], pinned: ['chr_a'], overrides: { backgroundLimit: 150 } });
  const result = buildContext(index, task, { text: '' });
  const [item] = result.items;
  ok(item!.text.includes(rule));
  deepStrictEqual(result.blockers, [{
    code: 'required-over-budget', missing: result.tokens.background - 150,
  }]);
  deepStrictEqual(causes(result), { chr_a: 'over-budget' });

  // The example of the specification: 16,000 in total with 10,000 in use leaves 6,000.
  const capacity = buildContext(index, wide({
    overrides: { backgroundLimit: 8000 }, capacity: { total: 16000, reserved: 10000 },
  }), { text: '' });
  strictEqual(capacity.tokens.available, 6000);
  const none = buildContext(index, wide({ capacity: { total: 10, reserved: 50 } }), { text: '' });
  deepStrictEqual(none.blockers, [{ code: 'required-over-budget', missing: 40 }]);
  strictEqual(buildContext(index, wide({ attachments: ['a.png'] }), { text: '' })
    .imagesOfUnknownCost, 1);
});

test('summaries replace text only when confirmed for the present version', () => {
  const body = '很長的規則'.repeat(40);
  const hash = hashBody('\n\n# 標題\n\n' + body + '\n');
  const run = (more: string, task: Partial<ContextTask> = {}) => {
    const index = build({ cty_a: [spec('霧港', 'summary: 只有郵船夜航\n' + more), body] });
    return buildContext(index, wide({ pinned: ['cty_a'], ...task }), { text: '' });
  };
  const small = { overrides: { backgroundLimit: 40 } };
  strictEqual(run('summary_hash: ' + hash).items[0]!.detail, 'full');
  const fresh = run('summary_hash: ' + hash, small).items[0]!;
  deepStrictEqual([fresh.detail, fresh.notices], ['summary', ['confirm-external']]);
  deepStrictEqual(causes(run('summary_hash: sha256-0', small)), { cty_a: 'over-budget' });
  deepStrictEqual(causes(run('', small)), { cty_a: 'over-budget' });
  const wanted = { ...small, summarized: ['cty_a'] };
  ok(run('summary_hash: sha256-0', wanted).items[0]!.notices.includes('summary-stale'));
  ok(run('', wanted).items[0]!.notices.includes('summary-unconfirmed'));
});

test('confirming a summary changes one line and becomes stale after an edit', () => {
  for (const eol of ['\n', '\r\n']) {
    const source = ['---', 'id: cty_a', 'type: country', 'summary: 短 # 註解', '---', '', '內文', '']
      .join(eol);
    const apply = (text: string) => {
      const { start, end, text: line } = confirmSummary(text)!;
      return text.slice(0, start) + line + text.slice(end);
    };
    const confirmed = apply(source);
    strictEqual(confirmed.replace(/summary_hash:.*\r?\n/, ''), source);
    strictEqual(apply(confirmed), confirmed);
    const isFresh = (text: string) => {
      const entry = parseEntry(text, config).entry!;
      return entry.summaryHash === hashBody(entry.body);
    };
    strictEqual(isFresh(confirmed), true);
    const edited = confirmed.replace('內文', '改過的內文');
    strictEqual(isFresh(edited), false);
    strictEqual(isFresh(apply(edited)), true);
  }
});

test('red envelope background of each P1 project keeps its secret and stays separate', async () => {
  const indexes = new ProjectIndexes();
  const outputs = await Promise.all(['fog-harbor', 'star-harbor'].map(async (name) => {
    const index = (await indexes.get(join('tests/fixtures', name)))!;
    const secret = index.entries.find(({ type }) => type === 'fact')!;
    const task = chooseEntry(wide({ instruction: '寫送信人看見紅色信封的一刻' }),
      secret.id, 'pinned');
    const result = buildContext(index, task, { text: '她看見那封紅色信封。' });
    deepStrictEqual(causes(result), { [secret.id]: 'external-forbidden' });
    strictEqual(result.items.some(({ entry }) => entry.type === 'event'), true);
    return renderContext(result, task, index.config.language);
  }));
  for (const output of outputs) {
    strictEqual(/NO_EXPORT|信件的來歷|登船紀錄|上一輪航程/.test(output), false);
  }
  ok(outputs[0]!.includes('燈塔熄滅') && !outputs[0]!.includes('返航'));
  ok(outputs[1]!.includes('返航窗口關閉') && !outputs[1]!.includes('燈塔'));
});
