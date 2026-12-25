import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import type { ContextResult } from '../../src/context/build-context';
import { chooseEntry, createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: focus
language: zh_tw
name_field: title
types:
  country: {label: 國度, prefix: cty, directory: notes, references: {chapters: {target: chapter, many: true, reading_order: true}}}
  chapter: {label: 篇章, prefix: chp, directory: notes, references: {cast: {target: character, many: true}}}
  character: {label: 角色, prefix: chr, directory: notes}
  event: {label: 事件, prefix: evt, directory: notes, references: {participants: {target: character, many: true}}}
  fact: {label: 事實, prefix: fct, directory: notes}
  relationship: {label: 關係, prefix: rel, directory: notes, references: {from: {target: character}, to: {target: character}}}
`);

function load(files: Record<string, [fields: string, length?: number]>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([id, [fields, length = 10]]) => {
    const { key } = CONFIG.types.find(({ prefix }) => id.startsWith(prefix))!;
    return parseEntryFile({
      path: id,
      text: `---\nid: ${id}\ntype: ${key}\nstatus: spec\n${fields}\n---\n\n${'字'.repeat(length)}\n`,
    }, CONFIG);
  }));
}

// The keeper has an older and a younger version, and both can appear in the chapter.
const FILES: Record<string, [string, number?]> = {
  cty_a: ['title: 國度\nchapters: [chp_a]', 600],
  chp_a: ['title: 渡口\ncast: [chr_a_old, chr_b_young, chr_c_guest, chr_d_boy]\nscenes:\n' +
    '  - {events: [evt_a], mentions: [evt_b], reveals: [fct_a]}', 100],
  chr_a_old: ['title: 老年的渡口看守', 400],
  chr_b_young: ['title: 年輕的渡口看守', 400],
  chr_c_guest: ['title: 過河的客人', 400],
  chr_d_boy: ['title: 路過的男孩', 400],
  evt_a: ['title: 渡河\nparticipants: [chr_a_old, chr_b_young, chr_c_guest]'],
  evt_b: ['title: 斷橋\nparticipants: [chr_b_young]'],
  fct_a: ['title: 橋是自己斷的\nknown_by: [chr_b_young, chr_c_guest]'],
  rel_a: ['title: 看守與客人\nfrom: chr_b_young\nto: chr_c_guest'],
};
const ids = ({ items }: ContextResult) => items.map(({ entry }) => entry.id).sort();
const task = (more: Partial<ContextTask> = {}): ContextTask =>
  ({ ...createTask('new-chapter'), position: 'chp_a', ...more });
const run = (index: ProjectIndex, chosen = task()) => buildContext(index, chosen, { text: '' });

test('keeps what the scenes name and who matters in them when space runs out', () => {
  const tight = run(load(FILES), task({ overrides: { backgroundLimit: 1200 } }));
  deepStrictEqual(ids(tight),
    ['chp_a', 'chr_b_young', 'chr_c_guest', 'evt_a', 'evt_b', 'fct_a', 'rel_a']);
  // The boy is listed, but nothing in the scenes involves him, so the country goes first.
  const wider = run(load(FILES), task({ overrides: { backgroundLimit: 2350 } }));
  strictEqual(ids(wider).includes('chr_a_old'), true);
  strictEqual(ids(wider).includes('cty_a'), true);
  strictEqual(ids(wider).includes('chr_d_boy'), false);
});

test('finds characters through the events when the chapter does not list them', () => {
  const [fields, length] = FILES.chp_a!;
  const index = load({ ...FILES, chp_a: [fields.replace(/cast: .*\n/, ''), length] });
  const result = run(index);
  deepStrictEqual(ids(result), ['chp_a', 'chr_a_old', 'chr_b_young', 'chr_c_guest', 'cty_a',
    'evt_a', 'evt_b', 'fct_a', 'rel_a']);
  const guest = result.items.find(({ entry }) => entry.id === 'chr_c_guest')!;
  deepStrictEqual([guest.priority, guest.reasons.map(({ kind, from }) => [kind, from?.id])],
    [1, [['scene', 'chp_a']]]);
});

test('secrets, exclusions and a range of 0 add nothing', () => {
  const [fields, length] = FILES.chp_a!;
  const files = { ...FILES, chp_a: [fields.replace(/cast: .*\n/, ''), length] as [string, number] };
  const secret = run(load({ ...files, evt_a: [FILES.evt_a![0] + '\nexternal_use: forbidden'] }));
  strictEqual(ids(secret).some((id) => id.startsWith('chr_') || id.startsWith('rel_')), false);

  const excluded = run(load(FILES), chooseEntry(task(), 'chr_c_guest', 'excluded'));
  strictEqual(ids(excluded).includes('rel_a'), false);
  ok(ids(excluded).includes('chr_b_young'));

  deepStrictEqual(ids(run(load(FILES), task({ overrides: { depth: 0 } }))), ['chp_a']);
});

test('a pin still comes before everything that the scenes name', () => {
  const pinned = chooseEntry(task({ overrides: { backgroundLimit: 600 } }), 'chr_d_boy', 'pinned');
  deepStrictEqual(ids(run(load(FILES), pinned)).slice(0, 2), ['chp_a', 'chr_d_boy']);
});
