import { deepStrictEqual, doesNotMatch, match, ok, rejects, strictEqual } from 'node:assert';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { allowEntries, pinAllowed } from '../../src/context/allowance';
import { buildContext } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { getParagraphAt } from '../../src/context/scan';
import { chooseEntry, createTask } from '../../src/context/task';
import type { ContextSettings, ContextTask } from '../../src/context/task';
import { readFrontMatter } from '../../src/core/entry';
import { searchEntries } from '../../src/core/entry-search';
import { filterEntries } from '../../src/core/entry-filter';
import { findImageOwners, planImageSearch } from '../../src/core/image-rules';
import { findFrontMatterIds } from '../../src/core/front-matter-ids';
import { findSection } from '../../src/core/headings';
import { markLinks } from '../../src/core/preview-links';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { findMissingEntries, readProposal } from '../../src/core/proposal';
import { parseQuery } from '../../src/core/query-parser';
import { findUnreadFolder, runQuery } from '../../src/core/query-run';
import { toText } from '../../src/core/query-values';
import { readProperties } from '../../src/core/properties';
import type { Property } from '../../src/core/properties';
import { suggestValues } from '../../src/core/fixed-values';
import { suggestFields } from '../../src/core/field-suggestions';
import { suggestReferences } from '../../src/core/reference-lookup';
import { findRelatedEntries } from '../../src/core/related-entries';
import { renameEntry } from '../../src/core/rename';
import { changeType } from '../../src/core/entry-type';
import { hashBody } from '../../src/core/summary-hash';
import { findTextMentions } from '../../src/core/text-mentions';
import { buildEventTimeline } from '../../src/narrative/event-timeline';
import { buildRelationGraph } from '../../src/narrative/relation-graph';
import type { GraphScope } from '../../src/narrative/relation-graph';
import { findImpact } from '../../src/narrative/impact';
import { findInformed, getAwareness } from '../../src/narrative/knowledge';
import { findReadings } from '../../src/narrative/reading-order';
import { listCharacterNumbers } from '../../src/narrative/numbers';
import { getRelationState } from '../../src/narrative/relation-state';
import { groupRelations } from '../../src/narrative/relations';
import { checkRequirements, findAppearances, findFirstReveals } from '../../src/narrative/scenes';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline } from '../../src/narrative/story-position';
import type { PositionSide } from '../../src/narrative/story-position';
import { findStoryOrder } from '../../src/narrative/story-order';
import { findBrokenPaths, findNewProblems } from '../../src/narrative/type-change';
import { createEntry, TemplateMissingError } from '../../src/editor/entry-files';
import { findImages } from '../../src/editor/image-files';
import { readProject } from '../../src/editor/project-files';
import { readTasks } from '../../src/editor/task-files';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { buildHandoff, findLeaks } from '../../src/export/handoff';

test('the example project is valid and shows what its guide describes', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  deepStrictEqual(index.problems, []);
  strictEqual(new Set(index.entries.map(({ type }) => type)).size, index.config.types.length);
  strictEqual(index.entries.some(({ body }) => body.includes('雙胞胎')), false);

  deepStrictEqual(searchEntries(index, 'lamp').map(({ entry, key }) => [entry.name, key]),
    [['賣燈人', 'name_en']]);

  const rule = index.entries.find(({ name }) => name === '敲鐘的規矩')!;
  strictEqual(rule.summaryHash, hashBody(rule.body));
  const secret = index.entries.find(({ externalUse }) => externalUse === 'forbidden')!;
  const mender = index.entries.find(({ name }) => name === '修鐘人')!;
  const task = {
    ...chooseEntry(createTask('new-chapter'), secret.id, 'pinned'), viewpoint: mender.id,
  };
  const result = buildContext(index, task, { text: '停擺之夜，修鐘人又聽見黃銅鑰匙的聲音。' });
  const names = result.items.map(({ entry }) => entry.name);
  ok(names.includes('停擺之夜') && names.includes('敲鐘的規矩'));
  deepStrictEqual(result.omitted.filter(({ entry }) => entry === secret).map(({ cause }) => cause),
    ['external-forbidden']);
  const handoff = buildHandoff(index, task, result, []);
  deepStrictEqual(findLeaks(index, handoff), []);
  strictEqual(handoff.task.includes(secret.name), false);

  // Allowed once, the secret joins the output, and nothing else in the example repeats it.
  const once = allowEntries(index, [secret.id]);
  const chapter = index.entries.find(({ name }) => name === '第十二聲')!;
  const own = createTask('new-chapter');
  const told = buildContext(once.index, pinAllowed(own, once.allowed),
    { text: '', currentPath: chapter.path });
  ok(told.items.some(({ entry }) => entry.id === secret.id));
  const output = buildHandoff(once.index, own, told, []);
  ok(output.task.includes(secret.name));
  deepStrictEqual(findLeaks(once.index, output), []);
});

test('the steps of the example about images give the described results', async () => {
  const root = 'examples/clock-tower';
  const load = async (name: string, edit = (text: string) => text) => {
    const { config, entries } = (await new ProjectIndexes().get(root))!;
    const index = buildProjectIndex(root, config, entries.map((entry) => {
      const text = readFileSync(join(root, entry.path), 'utf8');
      return parseEntryFile({ path: entry.path, text: entry.name === name ? edit(text) : text }, config);
    }));
    const current = index.entries.find((entry) => entry.name === name)!;
    return Promise.all(planImageSearch(current, index).map(async ({ searches, missing }) => {
      const paths = (await findImages(root, searches, config.exclude)).map(({ path }) => path);
      const owners = findImageOwners(paths, current, index);
      return missing.length ? missing : paths.map((path, position) =>
        [path.split('/').slice(2).join('/'), ...owners[position]!.map((owner) => owner.name)]);
    }));
  };
  const stall = 'clock_town/lamp_seller_stall.svg';
  const meeting = 'clock_town/lamp_seller_meets_clock_mender.svg';
  const old = ['lamp_seller/old/front.svg'];
  const young = ['lamp_seller/young/front.svg'];
  const scenes = [[meeting, '修鐘人', '鐘樓鎮'], [stall, '鐘樓鎮']];
  deepStrictEqual(await load('賣燈人'), [[old, young], scenes]);
  deepStrictEqual(await load('修鐘人'),
    [[['clock_mender/work/front.svg']], [[meeting, '賣燈人', '鐘樓鎮']]]);
  deepStrictEqual(await load('鐘樓鎮'),
    [[[meeting, '賣燈人', '修鐘人'], [stall, '賣燈人'], ['clock_town/silent_tower.svg']]]);
  deepStrictEqual(await load('賣燈人', (text) => text.replace('[young, old]', '[young]')),
    [[young], scenes]);
  deepStrictEqual(await load('修鐘人', (text) => text.replace(/picture_key.*/, '')),
    [['picture_key'], ['picture_key']]);
});

test('the steps of the example about the preview give the described results', async () => {
  const root = 'examples/clock-tower';
  const index = (await new ProjectIndexes().get(root))!;
  const chapter = index.entries.find(({ name }) => name === '第十二聲')!;
  const labels = (text: string) => markLinks(text).links.map(({ id, text: label }) =>
    label ?? index.entriesById.get(id)?.[0]!.name);
  deepStrictEqual(labels(chapter.body),
    ['停擺之夜', '那天晚上的鐘聲', '停擺之夜', '最後一盞燈', '守夜表', '修鐘人']);
  const guide = readFileSync('examples/README.md', 'utf8');
  const [, image] = /!\[鐘樓\]\((.+?)\)/.exec(guide)!;
  ok(existsSync(join(root, dirname(chapter.path), image!)));
  const [pasted] = /!\[網路圖片\].*/.exec(guide)!;
  deepStrictEqual(labels(pasted), [undefined]);

  const lamps = index.entries.find(({ name }) => name === '收燈的規矩')!;
  deepStrictEqual(lamps.headings.map(({ text }) => text),
    ['收燈的規矩', '收燈順序', '第 #12 號燈', 'Night Watch', '收燈順序']);
  const seller = index.entries.find(({ name }) => name === '賣燈人')!;
  const properties = readProperties(seller.frontMatter);
  deepStrictEqual(properties.slice(-3).map(({ key }) => key), ['picture_key', 'looks', 'stall']);
  const { fields } = properties.at(-1)!.value as { fields: Property[] };
  deepStrictEqual(fields.map(({ key }) => key), ['place', 'opened', 'goods', 'sign']);
  strictEqual(index.entriesById.get((fields[0]!.value as { text: string }).text)![0]!.name, '鐘樓鎮');
});

test('the steps of the example about links to sections give the described results', async () => {
  const root = 'examples/clock-tower';
  const index = (await new ProjectIndexes().get(root))!;
  const chapter = index.entries.find(({ name }) => name === '第十二聲')!;
  const event = index.entries.find(({ name }) => name === '停擺之夜')!;
  const targets = (entry: typeof chapter) => entry.links.flatMap(({ id, section }) => {
    const [target] = index.entriesById.get(id)!;
    return section ? [[target!.name, findSection(target!.headings, section.text)!.text]] : [];
  });
  deepStrictEqual(targets(chapter), [
    ['停擺之夜', '經過'], ['停擺之夜', '影響'], ['收燈的規矩', '第 #12 號燈'],
    ['收燈的規矩', 'Night Watch'], ['修鐘人', '猜想（未定案）'],
  ]);
  deepStrictEqual(targets(event), [['收燈的規矩', '收燈順序']]);
  const link = '[[fct_6t3ym9r2wq8c#';
  deepStrictEqual(suggestReferences(link, link.length, index)!.items.map(({ heading }) => heading),
    ['收燈的規矩', '收燈順序', '第 #12 號燈', 'Night Watch']);

  // Applies one change to one file and lists the problems of the whole project.
  const change = (path: string, edit: (text: string) => string) =>
    buildProjectIndex(root, index.config, index.entries.map((entry) => {
      const text = readFileSync(join(root, entry.path), 'utf8');
      return parseEntryFile(
        { path: entry.path, text: entry.path === path ? edit(text) : text }, index.config);
    })).problems.map((file) => [file.path, ...file.diagnostics.map(({ code }) => code)]);
  deepStrictEqual(change(event.path, (text) => text.replace('## 經過', '## 當晚')),
    [[chapter.path, 'section-missing']]);
  const broken = /\[\[evt_0.*/.exec(readFileSync('examples/README.md', 'utf8'))![0];
  deepStrictEqual(change(chapter.path, (text) => text + broken),
    [[chapter.path, 'link-missing', 'link-unresolved', 'link-unresolved']]);
  deepStrictEqual(change(chapter.path, (text) => text.replace('id: ' + chapter.id, 'id: "chp#1"')),
    [[chapter.path, 'id-not-linkable']]);

  const text = getParagraphAt(chapter.body, chapter.body.indexOf('輪到他守夜'));
  const task = createTask('new-chapter');
  const output = renderContext(
    buildContext(index, task, { text, currentPath: chapter.path }), task, 'zh_tw');
  ok(output.includes('修鐘人') && output.includes('守夜表'));
  strictEqual(/猜想|不缺零件/.test(output), false);
});

test('every type of a copied example accepts an unnamed entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-example-'));
  try {
    cpSync('examples/clock-tower', root, { recursive: true });
    const config = (await readProject(root))!;
    for (const { key } of config.types) {
      const { path } = await createEntry(root, config, key, '');
      ok(readFileSync(path, 'utf8').includes('name_status: unnamed'));
    }
    rmSync(join(root, '.worldbook/templates/character.md'));
    await rejects(createEntry(root, config, 'character', ''), TemplateMissingError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the steps of the example about undeclared references give the described results', async () => {
  const root = 'examples/clock-tower';
  const index = (await new ProjectIndexes().get(root))!;
  const storyline = index.entries.find(({ name }) => name === '沒有賣出的燈')!;
  deepStrictEqual(findRelatedEntries(index, storyline).map(({ entry, field }) => [entry.name, field]),
    [['賣燈人', 'clues.keeper']]);
  strictEqual(findFrontMatterIds(readFileSync(join(root, storyline.path), 'utf8')).length, 2);
  const text = readFileSync(join(root, storyline.path), 'utf8')
    .replace('keeper: chr_5w8jm4r7hq2c', 'keeper: chr_0000000000zz');
  const files = index.entries.map(({ path }) => parseEntryFile({
    path, text: path === storyline.path ? text : readFileSync(join(root, path), 'utf8'),
  }, index.config));
  deepStrictEqual(buildProjectIndex(root, index.config, files).problems.map((file) =>
    file.diagnostics.map(({ code }) => code)), [['field-id-unresolved']]);
});

test('the steps of the example about maintenance give the described results', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const find = (name: string) => index.entries.find((entry) => entry.name === name)!;
  const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name).sort();
  const layers = (name: string, depth: number) => findImpact(index, find(name), depth)
    .map((layer) => names(layer.map(({ entry }) => entry)));
  deepStrictEqual(layers('守夜會', 2), [
    ['修鐘人', '賣燈人'], ['停擺之夜', '沒有賣出的燈', '第十二聲', '賣燈人等著修鐘人'],
  ]);
  deepStrictEqual(layers('守夜會', Infinity)[2], ['停鐘的人', '收燈的規矩', '敲鐘的規矩']);
  strictEqual(layers('守夜會', Infinity).length, 3);
  ok(findImpact(index, find('守夜會'), 1)[0]!.every(({ more }) => more > 0));
  const event = find('停擺之夜');
  deepStrictEqual(names(findInformed(index, event).map(({ character }) => character)), ['修鐘人', '賣燈人']);

  const text = readFileSync(join('examples/clock-tower', event.path), 'utf8');
  const change = renameEntry(text, {
    nameField: 'name_zh_tw', name: '第十一聲', nameStatus: 'confirmed', formerName: event.name,
  })!;
  const renamed = text.slice(0, change.start) + change.text + text.slice(change.end);
  strictEqual(readFrontMatter(renamed)!.body, event.body);
  deepStrictEqual(findTextMentions(index.entries, [event.name], () => ['name_zh_tw'])
    .map(({ entry, place }) => [entry.name, place]).sort(),
  [['修鐘人', 'link'], ['停擺之夜', 'heading'], ['第十二聲', 'link']]);

  deepStrictEqual(names(filterEntries(index, { tags: ['夜市'] })), ['守夜會', '賣燈人']);
  deepStrictEqual(names(filterEntries(index, { tags: ['夜市'], types: ['character'] })), ['賣燈人']);
  deepStrictEqual(names(groupRelations(index, find('守夜會')).members.map(({ entry }) => entry)), ['修鐘人', '賣燈人']);
  deepStrictEqual(groupRelations(index, find('修鐘人')).relationships.map((item) =>
    [item.kind, item.isOutgoing, ...names(item.others)]), [['等待', false, '賣燈人']]);

  const proposal = readFileSync('examples/clock-tower/notes/proposals/20260112-210000.md', 'utf8');
  deepStrictEqual(readProposal(proposal), { status: 'pending', items: [], sources: {} });
  strictEqual(find('停擺之夜').status, 'spec');
  strictEqual(find('點燈童'), undefined);
});

test('the steps of the example about layers and common words give the described results', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const run = (overrides: Partial<ContextSettings>, text = '') => {
    const { items } = buildContext(index, { ...createTask('new-chapter'), overrides }, {
      text, currentPath: index.entries.find(({ name }) => name === '沒有賣出的燈')!.path,
    });
    return items.filter(({ reasons }) => reasons[0]!.kind !== 'current')
      .map(({ entry, priority, via }) => [entry.name, priority, ...via.map(({ name }) => name)]);
  };
  deepStrictEqual(run({}), [['賣燈人', 3]]);
  deepStrictEqual(run({ depth: 2 }),
    [['鐘樓鎮', 3, '賣燈人'], ['守夜會', 3, '賣燈人'], ['賣燈人', 3]]);
  const text = '鐘樓鎮今晚很安靜。';
  deepStrictEqual(run({}, text), [['鐘樓鎮', 1], ['賣燈人', 3]]);
  deepStrictEqual(run({ matchText: false }, text), [['賣燈人', 3]]);
});

test('the two writing tasks of the example chapter are valid and differ as described', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const { path } = index.entries.find(({ name }) => name === '第十二聲')!;
  const { tasks, damaged } = await readTasks('examples/clock-tower');
  deepStrictEqual(damaged, []);
  deepStrictEqual(tasks.map(({ name, owner, task }) =>
    [name, 'entry' in owner && index.entriesById.get(owner.entry)![0]!.path, task.mode]),
  [['寫重逢', path, 'new-chapter'], ['檢查守夜的規矩', path, 'check-settings']]);
  const [reunion, check] = tasks.map(({ task }) => {
    const result = buildContext(index, task, { text: '', currentPath: path });
    return { result, text: buildHandoff(index, task, result, []).task };
  });
  deepStrictEqual([reunion!.result.blockers, check!.result.blockers], [[], []]);
  const pinned = reunion!.result.items.filter(({ reasons }) =>
    reasons.some(({ kind }) => kind === 'pinned')).map(({ entry }) => entry.name);
  deepStrictEqual(pinned, ['賣燈人等著修鐘人']);
  ok(reunion!.text.includes('把兩人在攤位前的重逢寫成五百字'));
  ok(!check!.text.includes('重逢寫成') && check!.text.includes('只檢查守夜與收燈的規矩。'));
});

test('the steps of the example about excluded folders give the described results', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync('examples/clock-tower', root, { recursive: true });
  const source = readFileSync(join(root, '.worldbook/config.yaml'), 'utf8').replace(/\r\n/g, '\n');
  const own = source.replace('\ntypes:\n', '\ntypes:\n  idea:\n    label: 靈感\n    prefix: ide\n' +
    '    directory: notes/ideas\n');
  const read = async (text: string) => {
    writeFileSync(join(root, '.worldbook/config.yaml'), text);
    const index = (await new ProjectIndexes().get(root))!;
    return [index.config.warnings.map(({ code }) => code),
      searchEntries(index, '會走路的鐘樓').map(({ entry }) => entry.type), index.problems];
  };
  await createEntry(root, parseProjectConfig(own), 'idea', '會走路的鐘樓');
  deepStrictEqual(await read(own), [[], ['idea'], []]);
  deepStrictEqual(await read(own.replace('notes/archive]', 'notes/archive, notes/ideas]')),
    [['directory-excluded'], [], []]);
});

test('the steps of the example about unique fields give the described results', async () => {
  const { config, entries } = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const check = (change: (path: string, text: string) => string) =>
    buildProjectIndex('root', config, entries.map(({ path }) => parseEntryFile({
      path, text: change(path, readFileSync(join('examples/clock-tower', path), 'utf8')),
    }, config))).problems.map(({ path, diagnostics }) =>
      [entries.find((entry) => entry.path === path)!.name,
        ...diagnostics.map(({ code, names }) => [code, names])]);
  deepStrictEqual(check((_, text) => text), []);
  deepStrictEqual(check((_, text) => text.replace('clock_mender', 'Lamp_Seller')), [
    ['賣燈人', ['field-repeated', ['修鐘人']]], ['修鐘人', ['field-repeated', ['賣燈人']]],
  ]);
  // The rule only names characters, so a country may share the value.
  deepStrictEqual(check((_, text) => text.replace('clock_town', 'lamp_seller')), []);
});

test('the steps of the example about own fields give the described results', async () => {
  const { config, entries } = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const read = (name: string) => readFileSync(join('examples/clock-tower',
    entries.find((entry) => entry.name === name)!.path), 'utf8').replace(/\r\n/g, '\n');
  const seller = read('賣燈人');
  const typing = (line: string) => seller.replace('\nstall:', '\n' + line + '\nstall:');
  const at = (line: string) => seller.indexOf('\nstall:') + 1 + line.length;
  deepStrictEqual(suggestFields(typing('play'), at('play'), { config })!.items,
    [{ field: 'playable', shape: 'value' }]);
  deepStrictEqual(suggestValues(typing('playable: '), at('playable: '), { config })!.items,
    ['true', 'false']);
  deepStrictEqual(suggestFields(typing('temper'), at('temper'), { config })!.items,
    [{ field: 'temperament', shape: 'value', isList: true }]);

  const mender = read('修鐘人');
  const click = (after: string) =>
    suggestValues(mender, mender.indexOf(after) + after.length, { config })?.items;
  deepStrictEqual(click('status: sp'), ['idea', 'draft', 'spec', 'deprecated']);
  deepStrictEqual(click('temperament: [謹'), ['謹慎', '健談', '固執']);

  const check = (from: string, to: string) => {
    ok(mender.includes(from));
    return parseEntryFile({ path: 'a.md', text: mender.replace(from, to) }, config).diagnostics
      .map(({ code, field, value }) => [code, field, value]);
  };
  deepStrictEqual(check('謹慎, 固執', '謹慎, 懶散'), [['value-unlisted', 'temperament', '懶散']]);
  deepStrictEqual(check('playable: false', 'playable: "false"'),
    [['value-unlisted', 'playable', '"false"']]);
  deepStrictEqual(check('playable: false', 'playable: [false]'),
    [['value-not-single', 'playable', '[false]']]);
  deepStrictEqual(check('playable: false', 'playable: '), []);
});

test('the steps of the example about its own modes give the described results', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const { path } = index.entries.find(({ name }) => name === '賣燈人')!;
  const run = (mode: string, change: Partial<ContextTask> = {}, project = index) => {
    const task = { ...createTask(mode), ...change };
    const result = buildContext(project, task, { text: '', currentPath: path });
    return {
      result, handoff: buildHandoff(project, task, result, []),
      priorities: Object.fromEntries(
        result.items.map(({ entry, priority }) => [entry.name, priority])),
    };
  };
  const before = run('new-character');
  deepStrictEqual([before.priorities['停擺之夜'], before.priorities['賣燈人等著修鐘人']], [3, 3]);
  strictEqual(before.handoff.task.includes('# 本次指示'), false);
  const refine = run('refine-character', { instruction: '寫她的童年。' });
  deepStrictEqual([refine.priorities['停擺之夜'], refine.priorities['賣燈人等著修鐘人']], [1, 1]);
  strictEqual(refine.priorities['鐘樓鎮'], 2);
  ok(refine.handoff.task.includes(
    '# 本次指示\n\n補充這個角色的生平，不更動既有事件。\n\n寫她的童年。'));
  strictEqual(JSON.parse(refine.handoff.sources).mode, 'refine-character');
  // The instructions of the mode take room as well.
  ok(refine.result.tokens.instruction > run('new-character', { instruction: '寫她的童年。' })
    .result.tokens.instruction);

  const check = run('check-settings');
  strictEqual(check.priorities['修鐘人'], 3);
  strictEqual(check.result.tokens.available, 12000);
  strictEqual(check.handoff.task.includes('補充這個角色的生平'), false);

  // A mode that is gone works like the default one, and no choice of the author is lost.
  const gone = run('refine-charactr', { instruction: '寫她的童年。' });
  deepStrictEqual(gone.priorities, before.priorities);
  strictEqual(JSON.parse(gone.handoff.sources).mode, 'new-character');
  ok(gone.handoff.task.includes('# 本次指示\n\n寫她的童年。'));

  // A forbidden name is stopped there too.
  const secret = index.entries.find(({ externalUse }) => externalUse === 'forbidden')!;
  const contextModes = index.config.contextModes.map((mode) =>
    ({ ...mode, instruction: '別提到' + secret.name + '。' }));
  const leaking = { ...index, config: { ...index.config, contextModes } };
  deepStrictEqual(run('refine-character', {}, leaking).result.blockers.map(({ code }) => code),
    ['instruction-mentions-forbidden']);
});

test('the steps of the example about knowledge give the described results', async () => {
  const run = async (name: string, edit?: (text: string) => string) => {
    const { index, get, codes } = await loadStory('clock-tower', edit ? { [name]: edit } : {});
    return {
      index, get, codes,
      list: findInformed(index, get(name)).map(({ character, knowledge }) => [character.name,
        knowledge.source, knowledge.as, knowledge.strength,
        ...(knowledge.since ? [index.entriesById.get(knowledge.since.id)![0]!.name] : [])]),
    };
  };
  deepStrictEqual((await run('停擺之夜')).list,
    [['修鐘人', 'participant', 'knows', 100], ['賣燈人', 'participant', 'knows', 100]]);
  deepStrictEqual((await run('停鐘的人')).list,
    [['修鐘人', 'record', 'knows', 100], ['賣燈人', 'record', 'mistaken', 80, '停擺之夜']]);
  const guide = readFileSync('examples/README.md', 'utf8');
  const [line] = /known_by: \[\{who.*?\}\]/.exec(guide)!;
  const forgot = await run('停擺之夜', (text) => text.replace('status: spec', 'status: spec\n' + line));
  deepStrictEqual(forgot.list,
    [['修鐘人', 'participant', 'knows', 100], ['賣燈人', 'record', 'knows', 0]]);
  strictEqual(getAwareness(forgot.index, forgot.get('停擺之夜'), forgot.get('賣燈人').id).state, 'unknown');
  deepStrictEqual((await run('停鐘的人', (text) => text.replace(/, belief: [^}]*/, ''))).codes,
    ['停鐘的人 field-missing']);
  deepStrictEqual((await run('停鐘的人', (text) => text.replace('strength: 80', 'strength: 800'))).codes,
    ['停鐘的人 field-invalid']);
});

test('the steps of the example about changing types give the described results', async () => {
  const link = '[守夜表](../../lore/facts/fct_6t3ym9r2wq8c.md)';
  ok(readFileSync('examples/README.md', 'utf8').includes(link));
  const { index, get, codes } = await loadStory('clock-tower',
    { 第十二聲: (text) => text.trimEnd() + '\n\n' + link + '\n' });
  deepStrictEqual(codes, []);
  const plan = (name: string, type: string, directory: string) => {
    const entry = get(name);
    const text = readFileSync(join(index.root, entry.path), 'utf8');
    const { start, end, text: changed } = changeType(text, type)!;
    const path = directory + '/' + entry.id + '.md';
    return [
      findNewProblems(index, entry, { path, text: text.slice(0, start) + changed + text.slice(end) })
        .flatMap(({ path: file, diagnostics }) => diagnostics.map(({ code, field }) =>
          [index.entries.find((item) => item.path === file)?.name ?? file, code, field].join(' '))),
      findBrokenPaths(index, entry, path).map((item) => item.entry.name + ' ' + item.target),
    ];
  };
  deepStrictEqual(plan('收燈的規矩', 'event', 'notes/lore/events'),
    [[], ['第十二聲 ../../lore/facts/fct_6t3ym9r2wq8c.md']]);
  deepStrictEqual(plan('停擺之夜', 'fact', 'notes/lore/facts'), [[
    '停鐘的人 reference-type-mismatch event', '停鐘的人 reference-type-mismatch known_by.since',
    '收燈的規矩 reference-type-mismatch event', '敲鐘的規矩 reference-type-mismatch event',
    '賣燈人等著修鐘人 reference-type-mismatch event',
  ], []]);
});

/** Loads an example, after changing the text of some entries. */
async function loadStory(name: string, edits: Record<string, (text: string) => string> = {}) {
  const root = 'examples/' + name;
  const { config, entries } = (await new ProjectIndexes().get(root))!;
  const index = buildProjectIndex(root, config, entries.map((entry) => {
    const text = readFileSync(join(root, entry.path), 'utf8');
    return parseEntryFile({ path: entry.path, text: edits[entry.name]?.(text) ?? text }, config);
  }));
  const get = (title: string) => index.entries.find((entry) => entry.name === title)!;
  const codes = [...index.problems, ...checkStory(index)].flatMap(({ path, diagnostics }) =>
    diagnostics.map(({ code }) => index.entries.find((entry) => entry.path === path)!.name + ' ' + code));
  const seen = (title: string, other: string) =>
    findReadings(index, get(title)).map(({ getSeen }) => getSeen(get(other))).join();
  return { index, get, codes, seen };
}

test('the steps of the example with one reading order give the described results', async () => {
  const { index, get, codes, seen } = await loadStory('tide-letters');
  deepStrictEqual(codes, []);
  // The second chapter looks back, so the story order differs from the reading order.
  strictEqual(seen('離港的夜晚', '空信箱'), 'always');
  deepStrictEqual(findStoryOrder(index, get('弟弟離港')).later.map(({ name }) => name),
    ['送信人不再送信', '拆開紅色信封']);
  deepStrictEqual(findAppearances(index, get('弟弟離港')).map(({ chapter, scene }) =>
    [chapter.name, scene.heading!.text]), [['離港的夜晚', '碼頭']]);
  deepStrictEqual(checkRequirements(index, get('退潮')).map(({ isCertain }) => isCertain), [true]);
  deepStrictEqual(findFirstReveals(index, get('弟弟是自願離開的'))
    .map(({ chapter }) => chapter.name), ['退潮']);
  const result = buildContext(index, {
    ...createTask('new-chapter'), position: get('空信箱').id,
    pinned: [get('弟弟是自願離開的').id],
  }, { text: '' });
  deepStrictEqual(result.items.filter(({ notices }) => notices.includes('revealed-later'))
    .map(({ entry }) => entry.name), ['弟弟是自願離開的']);

  const moved = await loadStory('tide-letters', {
    退潮信: (text) => text.replace(/chapters: \[(\S+), (\S+), (\S+)\]/, 'chapters: [$3, $1, $2]'),
  });
  deepStrictEqual(moved.codes, ['退潮 requirement-uncertain', '紅色信封的寄件人 storyline-early']);
  const open = await loadStory('tide-letters',
    { 退潮: (text) => text.replace(/ {4}pays_off.*\r?\n/, '') });
  deepStrictEqual(open.codes, ['紅色信封的寄件人 storyline-unresolved']);
  const circle = await loadStory('tide-letters', {
    弟弟離港: (text) => text.replace('status: draft', 'status: draft\nafter: [evt_6x3dm8w2kq7t]'),
  });
  deepStrictEqual(circle.codes, ['弟弟離港 story-order-cycle']);

  const plan = (side: PositionSide, story = index) => {
    const task = {
      ...createTask('new-chapter'), position: get('送信人不再送信').id, positionSide: side,
    };
    const { items } = buildContext(story, task, { text: '' });
    const names = (isFuture: boolean) => items
      .filter(({ when }) => (when!.time === 'future') === isFuture).map(({ entry }) => entry.name);
    return [names(false), names(true)];
  };
  deepStrictEqual(plan('at'),
    [['送信人不再送信', '空信箱', '弟弟離港'], ['拆開紅色信封']]);
  deepStrictEqual(plan('before'),
    [['弟弟離港'], ['送信人不再送信', '空信箱', '拆開紅色信封']]);
  const end = (text: string) => text.replace('status: draft', 'status: draft\nended_by: evt_5d9km3x7tw2q');
  const ended = await loadStory('tide-letters', { 弟弟是自願離開的: end });
  deepStrictEqual(ended.codes, []);
  const late = buildContext(ended.index, {
    ...createTask('new-chapter'), position: get('拆開紅色信封').id,
    pinned: [get('弟弟是自願離開的').id],
  }, { text: '' });
  deepStrictEqual(late.items.filter(({ when }) => when!.isEnded).map(({ entry }) => entry.name),
    ['弟弟是自願離開的']);
  const reversed = await loadStory('tide-letters', {
    弟弟是自願離開的: (text) => end(text).replace('event: evt_2w7tk4q9md6x', 'event: evt_6x3dm8w2kq7t'),
  });
  deepStrictEqual(reversed.codes, ['弟弟是自願離開的 validity-reversed']);
});

test('the steps of the example about a viewpoint give the described results', async () => {
  const { index, get } = await loadStory('tide-letters');
  const fact = get('弟弟是自願離開的');
  const run = (position: string) => {
    const task = {
      ...createTask('new-chapter'), position: get(position).id, viewpoint: get('送信人').id,
      pinned: [fact.id],
    };
    const result = buildContext(index, task, { text: '' });
    return {
      cause: result.omitted.find(({ entry }) => entry === fact)?.cause,
      output: renderContext(result, task, 'zh_tw'),
    };
  };
  strictEqual(run('弟弟離港').cause, 'learned-later');
  const mistaken = run('送信人不再送信');
  strictEqual(mistaken.cause, undefined);
  ok(mistaken.output.includes('送信人誤信（80／100') && mistaken.output.includes('弟弟是被人帶走的'));
  strictEqual(/自願|沒有人帶走他/.test(mistaken.output), false);
  const informed = run('拆開紅色信封').output;
  ok(informed.includes('沒有人帶走他') && !informed.includes('被人帶走的'));
});

test('the steps of the example with free chapters give the described results', async () => {
  const { index, get, codes, seen } = await loadStory('two-harbors');
  deepStrictEqual(codes, []);
  strictEqual(seen('起霧的碼頭', '失憶的船員'), 'maybe');
  strictEqual(seen('第二場霧', '失憶的船員'), 'always');
  strictEqual(seen('第二場霧', '燈塔的名單'), 'maybe');
  strictEqual(seen('第二場霧', '兩座港口'), 'never');
  strictEqual(get('第二場霧').story!.unlockNote, '持有霧港的船牌');
  // An event can follow itself from an earlier loop, because that field is no story order.
  deepStrictEqual(findStoryOrder(index, get('霧再次升起')).earlier.map(({ name }) => name), ['船員落海']);
  const unlocked = await loadStory('two-harbors', {
    兩座港口: (text) => text.replace(', chp_7x4kq9t3dw8m', ''),
  });
  deepStrictEqual(unlocked.codes, ['兩座港口 requirement-uncertain']);
});

test('the steps of the example about relations give the described results', async () => {
  const { index, get, codes } = await loadStory('two-harbors');
  deepStrictEqual(codes, []);
  deepStrictEqual(groupRelations(index, get('船員')).relationships
    .map(({ kind, isOutgoing }) => [kind, isOutgoing]), [
    ['信任', true], ['猜疑', true], ['隱瞞', false], ['同鄉', true],
  ]);
  for (const name of ['船員', '看守人']) {
    strictEqual(groupRelations(index, get(name)).relationships
      .filter(({ kind, isMutual }) => kind === '同鄉' && isMutual).length, 1);
  }
  const describe = (position: string, viewpoint?: string) => {
    const task = {
      ...createTask('new-chapter'), position: get(position).id,
      pinned: ['船員', '看守人', '船員與看守人同鄉'].map((name) => get(name).id),
      ...(viewpoint ? { viewpoint: get(viewpoint).id } : {}),
    };
    return renderContext(buildContext(index, task, { text: '' }), task, 'zh_tw');
  };
  const [early, late] = [describe('船員落海'), describe('霧再次升起')];
  ok(early.includes('- 船員 → 看守人，好感度 60（0～100）') && early.includes('- 看守人 → 船員，好感度 80（0～100）'));
  ok(late.includes('- 船員 → 看守人，好感度 25（0～100）'));
  ok(late.includes('船員 ↔ 看守人，同鄉（先後未定），羈絆 40（0～100）'));
  strictEqual(describe('霧再次升起', '船員').includes('好感度 80'), false);
  const read = (position: string) => {
    const task = {
      ...createTask('new-chapter'), position: get(position).id,
      pinned: ['船員信任看守人', '船員猜疑看守人'].map((name) => get(name).id),
    };
    const output = renderContext(buildContext(index, task, { text: '' }), task, 'zh_tw');
    return output.split('\n').filter((line) => line.startsWith('船員 → 看守人'));
  };
  deepStrictEqual(read('船員落海'), ['船員 → 看守人，信任（成立）', '船員 → 看守人，猜疑（尚未開始）']);
  deepStrictEqual(read('霧再次升起'),
    ['船員 → 看守人，信任（成立，在此結束）', '船員 → 看守人，猜疑（成立）']);
});

test('the prequel of the example keeps the ending, the mistake and the truth apart', async () => {
  const { index, get, codes } = await loadStory('snow-line-post');
  deepStrictEqual(codes, []);
  const [keeper, chapter, chest] = [get('守站人'), get('藥架上的空位'), get('藥箱的去向')];
  const run = (change: Partial<ContextTask>) => {
    const task = { ...createTask('new-chapter'), position: get('封山前夜').id, ...change };
    const result = buildContext(index, task, { text: '', currentPath: chapter.path });
    const [background, future] = renderContext(result, task, 'zh_tw').split('# 已定的未來');
    return { result, background: background!, future: future! };
  };
  const pinned = ['雪崩', '驛站關門', '藥箱的去向', '山坡的裂縫'].map((name) => get(name).id);
  const view = run({ viewpoint: keeper.id, pinned });
  const truth = /生病的孩子|山下|裂開|藥箱的去向|山坡的裂縫/;
  ok(view.background.includes('守站人誤信（70／100') && view.background.includes('藥是商隊長帶走的'));
  strictEqual(truth.test(view.background + view.future), false);
  strictEqual(/雪崩|埋住|關門|虧欠/.test(view.background), false);
  ok(view.future.includes('### 雪崩') && view.future.includes('### 驛站關門'));
  deepStrictEqual(view.result.omitted.filter(({ cause }) => cause === 'not-known')
    .map(({ entry }) => entry.name), ['山坡的裂縫']);
  // The author still gets the truth, without the mistake of the character.
  const author = run({ pinned }).background;
  ok(author.includes('生病的孩子') && !author.includes('藥是商隊長帶走的'));
  // The finished chapter gives none of it away.
  strictEqual(truth.test(chapter.body) || /雪崩|誤會|送藥/.test(chapter.body), false);

  // Who knows what, whether relations hold, and how much affection there is.
  const at = (position: string) => {
    const getTime = createTimeline(index, get(position))!;
    return {
      knows: ['學徒', '守站人', '商隊長'].map((name) =>
        getAwareness(index, chest, get(name).id, getTime).state),
      relations: ['學徒與守站人', '守站人信任商隊長', '守站人懷疑商隊長', '守站人虧欠商隊長'].map((name) => {
        const { state, endsHere } = getRelationState(index, get(name), getTime)!;
        return endsHere ? 'ends here' : state;
      }),
      affection: listCharacterNumbers(index, keeper, getTime).filter(({ direction }) => direction === 'from')
        .map(({ other, value }) => [other.name, value]),
    };
  };
  deepStrictEqual(at('學徒來到驛站'), {
    knows: ['later', 'later', 'unknown'], relations: ['active', 'undecided', 'later', 'later'],
    affection: [['商隊長', 70], ['學徒', 60]],
  });
  deepStrictEqual(at('封山前夜'), {
    knows: ['known', 'belief', 'unknown'], relations: ['active', 'ends here', 'active', 'later'],
    affection: [['商隊長', 30], ['學徒', 60]],
  });
  deepStrictEqual(at('驛站關門'), {
    knows: ['known', 'known', 'unknown'], relations: ['ended', 'ended', 'ends here', 'active'],
    affection: [['商隊長', 30], ['學徒', 95]],
  });
});

test('the steps of the prequel tutorial give the described results', async () => {
  const tutorial = readFileSync('examples/prequel-tutorial.md', 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...tutorial.matchAll(/^( *)```text\n([\s\S]*?)^ *```$/gm)]
    .map(([, indent, text]) => text!.replaceAll('\n' + indent, '\n').trim());
  const [content, instruction, reply] = blocks as [string, string, string];
  strictEqual(blocks.length, 3);
  // The input box takes a single line.
  strictEqual(instruction.includes('\n'), false);

  const { config, entries } = (await new ProjectIndexes().get('examples/tide-letters'))!;
  const texts = new Map(entries.map(({ name, path }) =>
    [name, { path, text: readFileSync(join('examples/tide-letters', path), 'utf8') }]));
  const load = () => buildProjectIndex('root', config,
    [...texts.values()].map((file) => parseEntryFile(file, config)));
  const get = (name: string) => load().entries.find((entry) => entry.name === name)!;
  const change = (name: string, from: string | RegExp, to: string) => {
    const file = texts.get(name)!;
    const text = file.text.replace(from, to);
    ok(text !== file.text, name);
    texts.set(name, { ...file, text });
  };
  const add = (id: string, type: string, directory: string, name: string, body: string) =>
    texts.set(name, {
      path: `notes/${directory}/${id}.md`,
      text: `---\nid: ${id}\ntype: ${type}\nstatus: draft\nname_zh_tw: ${name}\n---\n\n${body}\n`,
    });
  const list = () => buildContext(load(), {
    ...createTask('new-chapter'), position: get('離港前一晚').id, instruction,
  }, { text: '', currentPath: get('離港前一晚').path })
    .items.map(({ entry, when }) => [entry.name, when!.time]);

  add('evt_8k3mw5t2qx7d', 'event', 'events', '離港前一晚', content);
  deepStrictEqual(list(), [['離港前一晚', 'present']]);
  const typing = '---\ntype: event\naf';
  deepStrictEqual(suggestFields(typing, typing.length, load())!.items.map(({ field }) => field), ['after']);
  const field = '---\ntype: event\nafter: [前一晚';
  deepStrictEqual(suggestReferences(field, field.length, load())!.items.map(({ entry }) => entry.name),
    ['離港前一晚']);
  change('弟弟離港', 'status: draft', 'status: draft\nafter: [evt_8k3mw5t2qx7d]');
  deepStrictEqual(list(), [['離港前一晚', 'present'], ['弟弟離港', 'future']]);

  // The passages come from the sample reply, and none of them needs a warning.
  const passages = Object.fromEntries(reply.split(/^## /m).slice(1).map((part) => {
    const [title, ...lines] = part.split('\n');
    return [title!, lines.join('\n').trim()];
  }));
  deepStrictEqual(Object.keys(passages), ['新條目', '既有資料更動', '未決假設', '跨故事影響']);
  const scene = passages['新條目']!.split('\n').slice(1).join('\n').trim();
  const update = { kind: 'change' as const, text: passages['既有資料更動']! };
  deepStrictEqual(findMissingEntries([{ kind: 'new', name: '廚房的燈', text: scene }, update], update), []);
  ok(passages['既有資料更動']!.includes(get('弟弟是自願離開的').body.split('\n').at(-2)!.trim()));

  add('chp_5m2wt8k4qd9x', 'chapter', 'chapters', '廚房的燈', scene);
  change('廚房的燈', 'status: draft', 'status: draft\nscenes:\n  - events: [evt_8k3mw5t2qx7d]');
  change('退潮信', /, (\S+)\]/, ', chp_5m2wt8k4qd9x, $1]');
  const index = load();
  deepStrictEqual([...index.problems, ...checkStory(index)], []);
  deepStrictEqual(findAppearances(index, get('離港前一晚')).map(({ chapter }) => chapter.name),
    ['廚房的燈']);
  const chapters = index.entries.find(({ name }) => name === '退潮信')!.references[0]!.values;
  strictEqual(chapters.at(-2)!.id, 'chp_5m2wt8k4qd9x');
});

test('the guide shows the text that its example really hands over', async () => {
  const { index, get } = await loadStory('snow-line-post');
  const chapter = get('藥架上的空位');
  const shown = /```text\r?\n(# 背景資料[\s\S]*?)```/.exec(readFileSync('docs/guide.md', 'utf8'))![1]!;
  const task = {
    ...createTask('new-chapter'), position: chapter.id, instruction: shown.trim().split(/\r?\n/).at(-1)!,
  };
  const output = renderContext(
    buildContext(index, task, { text: '', currentPath: chapter.path }), task, 'zh_tw');
  let offset = 0;
  for (const part of shown.replace(/\r\n/g, '\n').split('……').map((text) => text.trim())) {
    const start = output.indexOf(part, offset);
    ok(start !== -1, part);
    offset = start + part.length;
  }
});

test('the prequel chapter brings in its characters without any pin', async () => {
  const { index, get } = await loadStory('snow-line-post');
  const chapter = get('藥架上的空位');
  const { items } = buildContext(
    index, createTask('new-chapter'), { text: '', currentPath: chapter.path });
  const found = items.filter(({ reasons }) => reasons[0]!.kind === 'scene')
    .map(({ entry }) => entry.name);
  for (const name of ['守站人', '學徒', '商隊長', '學徒與守站人', '守站人懷疑商隊長']) {
    ok(found.includes(name), name);
  }
  strictEqual(chapter.references.some(({ values }) =>
    values.some(({ id }) => id.startsWith('chr_'))), false);
});

test('the steps of the example about the timeline give the described results', async () => {
  const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name);
  const show = async (edits: Record<string, (text: string) => string> = {}, by = {}) => {
    const { index, codes } = await loadStory('hourglass-inn', edits);
    const { groups, undecided, circles } = buildEventTimeline(index, by);
    return {
      codes, undecided: names(undecided), circles: names(circles.map(({ entry }) => entry)),
      layers: groups.map(({ layers }) => layers.map(names)),
      links: groups.flatMap(({ links }) =>
        links.map(({ earlier, later }) => earlier.name + '→' + later.name)),
    };
  };
  const loop = [['沙鐘第一次翻轉'], ['旅人在第一天醒來'], ['沙鐘再次翻轉', '老闆想起上一輪'], ['沙鐘停止']];
  const start = await show();
  deepStrictEqual([start.codes, start.circles], [[], []]);
  deepStrictEqual(start.layers, [[['旅店開張'], ['鐘匠留下沙鐘'], ...loop]]);
  deepStrictEqual(start.undecided.sort(), ['信差在雪中迷路', '寄出求助信']);

  // The letter first joins the events, and then goes before the loop.
  const letter = (text: string) => text.replace('status: draft', 'status: draft\nafter: [evt_8q2xd6w4mk9t]');
  const joined = await show({ 寄出求助信: letter });
  deepStrictEqual(joined.layers[0]![2]!.sort(), ['寄出求助信', '沙鐘第一次翻轉']);
  const placed = await show({
    寄出求助信: letter,
    沙鐘第一次翻轉: (text) => text.replace('after: [evt_8q2xd6w4mk9t]', 'after: [evt_8q2xd6w4mk9t, evt_5k9tw3m7dq4x]'),
  });
  deepStrictEqual(placed.layers, [[['旅店開張'], ['鐘匠留下沙鐘'], ['寄出求助信'], ...loop]]);
  ok(placed.links.includes('寄出求助信→沙鐘第一次翻轉') && !placed.links.includes('鐘匠留下沙鐘→沙鐘第一次翻轉'));

  const guest = await show({}, { character: 'chr_2k6xw8m4tq7d' });
  deepStrictEqual([guest.layers, guest.undecided],
    [[[['旅人在第一天醒來'], ['沙鐘再次翻轉'], ['沙鐘停止']]], ['寄出求助信']]);
  const clues = await show({}, { storyline: 'stl_8k4mt6x2qw7d' });
  deepStrictEqual([clues.layers, clues.undecided],
    [[[['旅人在第一天醒來'], ['沙鐘停止']]], ['寄出求助信']]);

  const circle = await show({
    旅人在第一天醒來: (text) => text.replace('after: [evt_2m6qx8k4wt7d]', 'after: [evt_2m6qx8k4wt7d, evt_4d7xq9m5kt3w]'),
  });
  deepStrictEqual(circle.codes.map((code) => code.split(' ')[1]), ['story-order-cycle']);
  deepStrictEqual(circle.circles.sort(), ['旅人在第一天醒來', '沙鐘停止', '沙鐘再次翻轉', '老闆想起上一輪'].sort());
});

test('the steps of the examples about the relationship graph give the described results', async () => {
  const draw = async (name: string, center?: string, position?: string, options: GraphScope = {},
    edits: Record<string, (text: string) => string> = {}) => {
    const { index, get, codes } = await loadStory(name, edits);
    const getTime = position && createTimeline(index, get(position));
    const graph = buildRelationGraph(index, {
      ...options, ...(center ? { center: get(center) } : {}), ...(getTime ? { getTime } : {}),
    });
    const lines = graph.groups.flatMap((group) => group.lines);
    return {
      codes, graph,
      people: graph.groups.flatMap(({ characters }) => characters.map(({ entry }) => entry.name)).sort(),
      lines: lines.map(({ relations }) => relations.map(({ entry, state }) => entry.fields.kind +
        (state ? ' ' + state.state + (state.endsHere ? ' here' : '') : '')).sort().join('+')).sort(),
    };
  };
  const isles = 'lantern-isles';
  const keeper = await draw(isles, '守燈人');
  deepStrictEqual([keeper.codes, keeper.people.length], [[], 5]);
  ok(keeper.lines.includes(['質疑', '信任', '隱瞞'].sort().join('+')));
  deepStrictEqual((await draw(isles, '熄燈的夜晚')).people,
    ['守燈人', '老會長', '掌舵的姊姊', '划槳的弟弟'].sort());
  const south = await draw(isles, '南灣');
  deepStrictEqual([south.people.length, south.people.includes('抄信人')], [6, true]);
  strictEqual(south.graph.groups[0]!.lines.some(({ ends }) =>
    ends.some(({ name }) => name === '抄信人')), false);
  const guild = ['守燈人', '領燈的學徒', '老會長'];
  deepStrictEqual((await draw(isles, '燈塔會')).people, [...guild].sort());
  deepStrictEqual((await draw(isles, '燈塔會', undefined, { isWide: true })).people,
    [...guild, '修燈匠', '掌舵的姊姊'].sort());
  const whole = await draw(isles);
  deepStrictEqual([whole.people.length, whole.lines.length, whole.graph.unrelatedCount], [9, 10, 1]);
  const cut = await draw(isles, undefined, undefined, {},
    { 姊弟: (text) => text.replace(/^to: .*$/m, 'to:') });
  deepStrictEqual(cut.graph.broken.map(({ entry, cause }) => [entry.name, cause]), [['姊弟', 'empty']]);

  const at = (position: string, options?: GraphScope) =>
    draw('snow-line-post', '守站人', position, options);
  deepStrictEqual((await at('學徒來到驛站')).lines, ['信任 undecided', '師徒 active']);
  deepStrictEqual((await at('封山前夜')).lines, ['信任 active here+懷疑 active', '師徒 active']);
  deepStrictEqual((await at('雪崩')).lines, ['師徒 active here', '懷疑 active']);
  const closed = await at('驛站關門');
  deepStrictEqual([closed.lines, closed.people.includes('學徒')],
    [['懷疑 active here+虧欠 active'], false]);
  ok((await at('驛站關門', { showsAll: true })).lines.includes('師徒 ended'));
});

test('the example page lists entries as its guide describes', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const page = readFileSync('examples/clock-tower/notes/views/characters.md', 'utf8')
    .replace(/\r\n/g, '\n');
  const queries = [...page.matchAll(/```dataview\n([\s\S]*?)```/g)].map(([, source]) => source!);
  const names = (source: string) =>
    runQuery(index, parseQuery(source).query!).rows.map(({ entry }) => entry!.name).sort();
  deepStrictEqual(queries.map(names), [['修鐘人', '賣燈人'], ['停鐘的人', '敲鐘的規矩']]);
  const { problem } = parseQuery(queries[0]!.replace('SORT name_zh_tw', 'SORT file.mtime'));
  deepStrictEqual([problem?.code, problem?.text, problem?.line], ['unsupported', 'file.mtime', 3]);
});

test('the example page lists files that are no entries as its guide describes', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  const page = readFileSync('examples/clock-tower/notes/views/tasks.md', 'utf8')
    .replace(/\r\n/g, '\n');
  const { query } = parseQuery(/```dataview\n([\s\S]*?)```/.exec(page)![1]!);
  deepStrictEqual(runQuery(index, query!).rows.map(({ entry, values }) =>
    [entry!.name, ...values.map(toText)]),
  [['整理燈的價格', 'T-002', 'ready', ''], ['補寫守夜會的排班', 'T-003', 'review', 'T-002']]);
  deepStrictEqual(searchEntries(index, '整理燈的價格'), []);
  const config = readFileSync('examples/clock-tower/.worldbook/config.yaml', 'utf8');
  const without = parseProjectConfig(config.replace(/^query_directories.*$/m, ''));
  deepStrictEqual(findUnreadFolder(without, query!), { path: 'notes/tasks' });
});

test('the example page counts characters as its guide describes', () => {
  const root = 'examples/lantern-isles';
  const page = readFileSync(join(root, 'notes/views/countries.md'), 'utf8').replace(/\r\n/g, '\n');
  const query = parseQuery(/```dataview\n([\s\S]*?)```/.exec(page)![1]!).query!;
  const config = parseProjectConfig(readFileSync(join(root, '.worldbook/config.yaml'), 'utf8'));
  const files = ['countries', 'characters'].flatMap((folder) =>
    readdirSync(join(root, 'notes', folder)).map((name) => {
      const path = `notes/${folder}/${name}`;
      return { path, text: readFileSync(join(root, path), 'utf8') };
    }));
  const count = (sources: typeof files) => Object.fromEntries(runQuery(
    buildProjectIndex('root', config, sources.map((source) => parseEntryFile(source, config))),
    query).rows.map(({ values }) => values.map(toText)));
  deepStrictEqual(count(files), { 北礁: '4', 南灣: '6' });
  // The lamp mender belongs to both countries, and a new country has no characters yet.
  const both = files.map((source) => source.path.endsWith('chr_2q6dw8x4kt9m.md')
    ? { ...source, text: source.text.replace('[cty_2m7xk4t9wq3d]',
      '[cty_2m7xk4t9wq3d, cty_8w3qd6k2mx5t]') }
    : source);
  deepStrictEqual(count(both), { 北礁: '4', 南灣: '7' });
  deepStrictEqual(count([...files, {
    path: 'notes/countries/cty_new.md',
    text: '---\nid: cty_new\ntype: country\nname_zh_tw: 霧沙洲\n---\n',
  }]), { 北礁: '4', 南灣: '6', 霧沙洲: '0' });
});

test('the steps of the example about groups give the described results', async () => {
  const { index, get, codes } = await loadStory('night-crossing');
  deepStrictEqual(codes, []);
  const at = (position?: string) => position && createTimeline(index, get(position)) || undefined;
  const read = (name: string, position?: string) => {
    const { members, relationships } = groupRelations(index, get(name), at(position));
    return [
      members.map(({ entry, via }) => entry.name + (via ? '（' + via.name + '）' : '')).sort(),
      relationships.map(({ kind, isOutgoing, others }) =>
        [kind, isOutgoing ? '→' : '←', others[0]!.name].join(' ')).sort(),
    ];
  };
  deepStrictEqual(read('夜航隊'), [
    ['守燈的位置', '掌舵人', '收繩人', '數客人的人', '添油的弟弟（守燈的位置）', '點燈的姊姊（守燈的位置）'].sort(),
    ['追查 ← 霧稅關', '敵視 ← 霧稅關', '隊員 ← 收繩人'].sort(),
  ]);
  deepStrictEqual(read('守燈的位置'), [['添油的弟弟', '點燈的姊姊'].sort(), []]);
  deepStrictEqual(read('霧稅關'), [['查夜人', '數客人的人'].sort(), [
    '敵視 ← 掌舵人', '敵視 ← 點燈的姊姊', '敵視 → 夜航隊', '追查 → 夜航隊', '臥底 ← 數客人的人'].sort()]);
  deepStrictEqual(read('添油的弟弟'), [[], []]);
  deepStrictEqual(['第一次夜航', '封港'].map((name) => read('夜航隊', name)[0]!.includes('收繩人')),
    [true, false]);

  // Everyone takes over what the crew has, unless they have a relation of their own.
  const takeOver = (name: string, position?: string) => groupRelations(index, get(name), at(position))
    .inherited.map(({ kind, isMutual, isOutgoing, others, group }) =>
      [kind, isMutual ? '↔' : isOutgoing ? '→' : '←', others[0]!.name, group.name].join(' ')).sort();
  const hunted = '追查 ← 霧稅關 夜航隊';
  deepStrictEqual(takeOver('添油的弟弟'), [hunted, '敵視 ↔ 霧稅關 夜航隊'].sort());
  deepStrictEqual(takeOver('掌舵人'), [hunted, '敵視 ← 霧稅關 夜航隊'].sort());
  deepStrictEqual(takeOver('點燈的姊姊'), [hunted]);
  deepStrictEqual(takeOver('查夜人'), ['敵視 ↔ 夜航隊 霧稅關']);
  deepStrictEqual(takeOver('數客人的人'),
    [hunted, '敵視 ↔ 霧稅關 夜航隊', '敵視 ↔ 夜航隊 霧稅關'].sort());
  deepStrictEqual([takeOver('收繩人', '第一次夜航').length, takeOver('收繩人', '封港')], [2, []]);
  deepStrictEqual(groupRelations(index, get('掌舵人')).relationships.flatMap(({ replaces = [] }) =>
    replaces.map(({ name }) => name)), ['霧稅關與夜航隊互相敵視']);
  // Both sides can hate each other with different strength.
  deepStrictEqual(listCharacterNumbers(index, get('掌舵人')).map(({ value, direction }) =>
    [value, direction]), [[100, 'from']]);

  // Background names whose stance it is, and never gives a secret membership away.
  const hand = (viewpoint?: string) => {
    const task = {
      ...createTask('new-chapter'), pinned: [get('添油的弟弟').id, get('數客人的人').id],
      ...(viewpoint ? { viewpoint: get(viewpoint).id } : {}),
    };
    return renderContext(buildContext(index, task, { text: '' }), task, 'zh-tw');
  };
  match(hand(), /- 添油的弟弟 ↔ 霧稅關，敵視，敵對程度 10（0～100）（群組「夜航隊」的立場，不一定是本人的）/);
  match(hand(), /群組「霧稅關」的立場/);
  match(hand('掌舵人'), /群組「夜航隊」的立場/);
  doesNotMatch(hand('掌舵人'), /群組「霧稅關」的立場|臥底|追查/);

  const relation = readFileSync('examples/night-crossing/' + get('掌舵人敵視霧稅關').path, 'utf8')
    .replace(/^to: .*$/m, 'to: ');
  deepStrictEqual([...new Set(suggestReferences(relation, relation.indexOf('to: ') + 4, index)!.items
    .map(({ entry }) => entry.type))].sort(), ['character', 'organization']);

  const count = (graph: ReturnType<typeof buildRelationGraph>) => [
    graph.characterCount, graph.otherCounts.get('organization'), graph.lineCount];
  const crew = buildRelationGraph(index, { center: get('夜航隊') });
  deepStrictEqual(count(crew), [5, 1, 4]);
  const [{ characters, frames }] = crew.groups as [(typeof crew.groups)[0]];
  deepStrictEqual(characters.map(({ entry, frame }) => [entry.name, frame?.name]), [
    ['點燈的姊姊', '守燈的位置'], ['掌舵人', '夜航隊'], ['添油的弟弟', '守燈的位置'],
    ['收繩人', '夜航隊'], ['數客人的人', '夜航隊'], ['霧稅關', undefined]]);
  deepStrictEqual(buildRelationGraph(index, { center: get('夜航隊'), getTime: at('封港') })
    .groups[0]!.characters.some(({ entry }) => entry.name === '收繩人'), false);
  deepStrictEqual(frames.map(({ entry, frame }) => [entry.name, frame?.name]),
    [['夜航隊', undefined], ['守燈的位置', '夜航隊']]);
  const folded = buildRelationGraph(index,
    { center: get('夜航隊'), folded: new Set([get('守燈的位置').path]) }).groups[0]!;
  deepStrictEqual(folded.characters.find(({ entry }) => entry.name === '守燈的位置')!.foldedCount, 2);
  deepStrictEqual(folded.lines.filter(({ inner }) => inner.length).map(({ ends }) =>
    ends.map(({ name }) => name).sort()),
  [['守燈的位置', '掌舵人'].sort(), ['守燈的位置', '霧稅關'].sort()]);
  deepStrictEqual(count(buildRelationGraph(index)), [3, 2, 5]);
  deepStrictEqual([count(buildRelationGraph(index, { category: 'affection' })),
    count(buildRelationGraph(index, { category: 'none' }))], [[2, undefined, 1], [2, undefined, 1]]);
  // The whole crew has only two people with a relation, and one position with a single one.
  deepStrictEqual(buildRelationGraph(index, { hasFrames: true }).groups.flatMap((group) =>
    group.frames.map(({ entry }) => entry.name)), ['夜航隊']);

  const circle = await loadStory('night-crossing', {
    夜航隊: (text) => text.replace('kind: 隊伍', 'kind: 隊伍\norganizations: [org_4qaa9i1n5hjh]'),
  });
  deepStrictEqual(circle.codes.map((code) => code.split(' ').at(-1)), ['group-cycle']);
});

test('the steps of the example about lines and loops give the described results', async () => {
  const { index, get, codes, seen } = await loadStory('echo-ferry');
  deepStrictEqual(codes, []);
  const at = (position: string) => createTimeline(index, get(position))!;
  const states = (position: string) => [
    '岑雨與魏堤結盟', '岑雨欠何槳一條命', '岑雨與魏堤同行', '岑雨接替何槳',
  ].map((name) => getRelationState(index, get(name), at(position))!.state);
  deepStrictEqual(states('水位上漲'), ['possible', 'possible', 'possible', 'possible']);
  deepStrictEqual(states('走上堤防'), ['active', 'excluded', 'possible', 'possible']);
  deepStrictEqual(states('划進水路'), ['excluded', 'active', 'possible', 'possible']);
  deepStrictEqual(states('渡口重逢'), ['undecided', 'undecided', 'possible', 'possible']);
  deepStrictEqual(states('接下渡口'), ['undecided', 'undecided', 'excluded', 'active']);

  const trust = (position: string) =>
    listCharacterNumbers(index, get('岑雨'), at(position))[0]!.value;
  deepStrictEqual(['水位上漲', '走上堤防', '划進水路', '渡口重逢'].map(trust),
    [20, 20, 90, undefined]);
  const knows = (position: string) =>
    getAwareness(index, get('走上堤防'), get('岑雨').id, at(position)).state;
  deepStrictEqual(['水位上漲', '走上堤防', '划進水路'].map(knows), ['later', 'known', 'unknown']);

  const order = findStoryOrder(index, get('走上堤防'));
  const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name).sort();
  deepStrictEqual([names(order.excluded), names(order.possible), names(order.undecided)],
    [['划進水路'], names([get('上船離開'), get('接下渡口')]), []]);
  const { groups: [group], circles, undecided } = buildEventTimeline(index);
  deepStrictEqual([circles, undecided, group!.layers.length], [[], [], 8]);
  deepStrictEqual(group!.loops.map(({ earlier, later }) => [earlier.name, later.name]),
    [['寄出名冊', '名冊出現']]);

  // Both lines show the same fact, so readers know it wherever they come from.
  deepStrictEqual([seen('重逢的渡口', '堤防上的燈'), seen('重逢的渡口', '水裡的燈')], ['maybe', 'maybe']);
  deepStrictEqual(checkRequirements(index, get('重逢的渡口')).map(({ isCertain }) => isCertain), [true]);

  const pinned = ['堤防裡是空的', '岑雨欠何槳一條命', '岑雨接替何槳'].map((name) => get(name).id);
  const used = (position: string) => buildContext(index,
    { ...createTask('new-chapter'), position: get(position).id, pinned }, { text: '' }).items
    .filter(({ entry }) => pinned.includes(entry.id)).map(({ entry }) => entry.name).sort();
  deepStrictEqual(used('走上堤防'), names([get('堤防裡是空的'), get('岑雨接替何槳')]));
  deepStrictEqual(used('划進水路'), names([get('岑雨欠何槳一條命'), get('岑雨接替何槳')]));

  const load = async (edits: Record<string, (text: string) => string>) =>
    (await loadStory('echo-ferry', edits)).codes;
  const loop = await loadStory('echo-ferry', {
    名冊出現: (text) => text.replace('loop_start: true\n', '').replace('loop_start: true\r\n', ''),
  });
  // One circle for each line, and both can be opened at the same place.
  deepStrictEqual(loop.codes.map((code) => code.split(' ')[1]), ['story-order-cycle', 'story-order-cycle']);
  deepStrictEqual(checkStory(loop.index).flatMap(({ diagnostics }) => diagnostics.map(({ value }) => value)),
    ['名冊出現', '名冊出現']);
  deepStrictEqual(await load({ 水位上漲: (text) =>
    text.replace(/branches: \[(\w+), \w+\]/, 'branches: [$1]') }), ['水位上漲 branches-too-few']);
  deepStrictEqual(await load({ 划進水路: (text) =>
    text.replace('status:', 'after: [' + get('走上堤防').id + ']\nstatus:') }), ['水位上漲 branches-in-line']);
  deepStrictEqual(await load({ 水裡的燈: (text) =>
    text.replace(/ {4}reveals:.*\r?\n/, '') }), ['重逢的渡口 requirement-uncertain']);
});
