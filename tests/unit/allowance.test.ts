import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { allowEntries, pinAllowed } from '../../src/context/allowance';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { buildHandoff, findLeaks } from '../../src/export/handoff';

const config = parseProjectConfig(`schema_version: 1
project_id: allowance
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: people}
  fact:
    label: 事實
    prefix: fct
    directory: facts
    references:
      about: {target: fact, many: true}
`);
const fact = (id: string, title: string, body: string, fields = 'external_use: forbidden') => ({
  path: 'facts/' + id + '.md',
  text: `---\nid: ${id}\ntype: fact\nstatus: spec\ntitle: ${title}\n${fields}\n---\n\n${body}\n`,
});
const files = [
  fact('fct_end', '燈塔的結局', '燈塔最後沉進了海底。守燈人留在塔頂。',
    'external_use: forbidden\nabout: [fct_deep]'),
  fact('fct_deep', '海底的門', '門後是另一座燈塔的樓梯。'),
  fact('fct_twin', '沉沒', '燈塔最後沉進了海底。'),
  fact('fct_open', '燈油', '燈油每週送來一次。', ''),
  { path: 'people/chr_a.md', text: '---\nid: chr_a\ntype: character\nstatus: spec\ntitle: 船員\n---\n' },
];
const load = (sources = files) =>
  buildProjectIndex('root', config, sources.map((source) => parseEntryFile(source, config)));

function handOver(ids: string[], change: Partial<ContextTask> = {}, sources = files) {
  const { index, allowed } = allowEntries(load(sources), ids);
  const task = { ...createTask(), ...change };
  const result = buildContext(index, pinAllowed(task, allowed), { text: '燈油' });
  return {
    names: result.items.map(({ entry }) => entry.id).sort(), result,
    leaks: findLeaks(index, buildHandoff(index, task, result, [])),
  };
}

test('an allowed entry is included, and other secrets still stop the handoff', () => {
  const source = load();
  deepStrictEqual(handOver([]).names, ['fct_open']);
  const { names, leaks, result } = handOver(['fct_end']);
  // What it refers to does not come along.
  deepStrictEqual(names, ['fct_end', 'fct_open']);
  deepStrictEqual(result.omitted.map(({ entry, cause }) => [entry.id, cause]),
    [['fct_deep', 'external-forbidden']]);
  deepStrictEqual(leaks.map(({ kind, entry, clause }) => [kind, entry.id, clause]),
    [['text', 'fct_twin', '燈塔最後沉進了海底']]);
  deepStrictEqual(handOver(['fct_end', 'fct_twin']).leaks, []);
  // The index of the project itself never changes.
  strictEqual(allowEntries(source, ['fct_end']).index === source, false);
  strictEqual(source.entriesById.get('fct_end')![0]!.externalUse, 'forbidden');
  strictEqual(allowEntries(source, ['fct_open', 'fct_none']).index, source);
});

test('allowing lifts no other limit, and an unclear ID allows nothing', () => {
  const instruction = '寫燈塔的結局';
  const codes = (ids: string[], text: string) =>
    handOver(ids, { instruction: text }).result.blockers.map(({ code }) => code);
  deepStrictEqual(codes([], instruction), ['instruction-mentions-forbidden']);
  deepStrictEqual(codes(['fct_end'], instruction), []);
  deepStrictEqual(codes(['fct_end'], instruction + '與海底的門'), ['instruction-mentions-forbidden']);

  // The viewpoint character knows of no such thing.
  const secret = fact('fct_end', '燈塔的結局', '燈塔最後沉進了海底。',
    'external_use: forbidden\nknown_by: []');
  const { names } = handOver(['fct_end'], { viewpoint: 'chr_a' }, [secret, files[4]!]);
  strictEqual(names.includes('fct_end'), false);

  const copy = { ...files[0]!, path: 'facts/copy.md' };
  deepStrictEqual(allowEntries(load([...files, copy]), ['fct_end']).allowed, []);
  // The stored task keeps the author's own choices.
  const task = { ...createTask(), excluded: ['fct_end', 'fct_open'] };
  const { allowed } = allowEntries(load(), ['fct_end']);
  const pinned = pinAllowed(task, allowed);
  deepStrictEqual([pinned.pinned, pinned.excluded], [['fct_end'], ['fct_open']]);
  deepStrictEqual([task.pinned, task.excluded], [[], ['fct_end', 'fct_open']]);
  ok(pinAllowed(task, []) === task);
});
