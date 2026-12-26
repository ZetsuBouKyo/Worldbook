import { deepStrictEqual, match, strictEqual, throws } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { listCategoryFilters } from '../../src/core/relation-kinds';
import { listAllGroups, listMembers } from '../../src/narrative/groups';
import { createInheritance } from '../../src/narrative/inherited';
import { listCharacterNumbers, listSharedNumbers } from '../../src/narrative/numbers';
import { buildRelationGraph } from '../../src/narrative/relation-graph';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline } from '../../src/narrative/story-position';

const CONFIG = `schema_version: 1
project_id: memberships
language: zh_tw
name_field: name
types:
  character:
    {label: 角色, prefix: chr, directory: characters, references: {organizations: {target: organization, many: true}}}
  organization:
    {label: 群組, prefix: org, directory: groups, references: {organizations: {target: organization, many: true}}}
  event:
    {label: 事件, prefix: evt, directory: events, references: {after: {target: event, many: true, story_order: true}}}
  relationship:
    label: 關係
    prefix: rel
    directory: relations
    references:
      from: {target: character, also: [organization]}
      to: {target: character, also: [organization]}
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
    kinds:
      - {label: 隊長, membership: true}
      - {label: 學徒, from: 徒弟, to: 師門, membership: true}
      - {label: 敵視, categories: [conflict]}
      - {label: 夫妻, categories: [kinship, affection]}
      - 認識
    shared_values:
      hostility: {label: 敵對, by_direction: true}
      closeness: {label: 親近}
`;

function build(files: Record<string, string>, source = CONFIG): ProjectIndex {
  const config = parseProjectConfig(source);
  return buildProjectIndex('root', config, Object.entries(files).map(([id, text]) => {
    const type = { c: 'character', g: 'organization', e: 'event', r: 'relationship' }[id[0]!];
    return parseEntryFile({
      path: id + '.md', text: `---\nid: ${id}\ntype: ${type}\nstatus: spec\n${text}\n---\n`,
    }, config);
  }));
}

const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id);
const at = (index: ProjectIndex, id: string) => createTimeline(index, get(index, id));
const codes = (index: ProjectIndex) => [...index.problems, ...checkStory(index)]
  .flatMap(({ path, diagnostics }) => diagnostics.map(({ code }) => path + ' ' + code)).sort();

test('check the settings of kinds and numbers', () => {
  const { types, warnings } = parseProjectConfig(CONFIG);
  const { kinds, sharedValues } = types.at(-1)!;
  deepStrictEqual(kinds.slice(1, 4), [
    { label: '學徒', from: '徒弟', to: '師門', isMembership: true },
    { label: '敵視', categories: ['conflict'] }, { label: '夫妻', categories: ['kinship', 'affection'] },
  ]);
  deepStrictEqual([sharedValues.map(({ isByDirection }) => isByDirection), warnings], [[true, undefined], []]);
  deepStrictEqual(listCategoryFilters(parseProjectConfig(CONFIG)),
    ['kinship', 'affection', 'conflict', 'none']);
  const reject = (from: string, to: string, field: string, reason: string) => throws(
    () => parseProjectConfig(CONFIG.replace(from, to)),
    (error) => error instanceof ConfigError && error.field === field && error.reason === reason);
  const only = 'to: {target: character}';
  reject('to: {target: character, also: [organization]}', only, 'relationship.kinds[0].membership', 'needs-group');
  reject('by_direction: true', 'by_direction: sometimes', 'relationship.shared_values.hostility.by_direction', 'flag');
  reject('[conflict]', 'conflict', 'relationship.kinds[2].categories', 'list');
  // A category that does not exist changes nothing else.
  const odd = parseProjectConfig(CONFIG.replace('[conflict]', '[conflicts, 對立]'));
  deepStrictEqual(odd.warnings.map(({ code, name, other }) => [code, name, other]),
    [['category-unknown', 'conflicts', 'conflict'], ['category-unknown', '對立', undefined]]);
  strictEqual(odd.types.at(-1)!.kinds[2]!.categories, undefined);
});

test('keep the numbers of both directions apart', () => {
  const index = build({
    cA: '', cB: '', cC: '',
    r1: 'from: cA\nto: cB\nhostility: 100\ncloseness: 1', r2: 'from: cB\nto: cA\nhostility: 10\ncloseness: 2',
    r3: 'from: cA\nto: cC\nmutual: true\nhostility: 5', r4: 'from: cC\nto: cB\nhostility: 1',
    r5: 'from: cC\nto: cB\nhostility: 2',
  });
  const numbers = (id: string) => listCharacterNumbers(index, get(index, id))
    .map(({ field, value, direction, other, isRepeated }) =>
      [field.key, direction, other.id, isRepeated ? 'repeated' : value].join(' '));
  deepStrictEqual(numbers('cA'), ['hostility from cB 100', 'closeness both cB repeated',
    'hostility to cB 10', 'closeness both cB repeated', 'hostility both cC 5']);
  deepStrictEqual(codes(index), ['r1.md', 'r2.md', 'r4.md', 'r5.md'].map((path) => path + ' shared-number-repeated'));
  // A number for both directions leaves no room for another one.
  const both = build({ cA: '', cB: '', r1: 'from: cA\nto: cB\nmutual: true\nhostility: 1',
    r2: 'from: cB\nto: cA\nhostility: 2' });
  deepStrictEqual(listSharedNumbers(both).map(({ repeated }) => repeated.length), [1, 1]);
});

const CREW = {
  gCrew: '', gGuild: '', e1: '', e2: 'after: [e1]', e3: 'after: [e2]', eApart: '',
  cHead: 'organizations: [gGuild, gCrew]', cOld: '', cSpy: 'organizations: [gCrew]', cNew: '', cFoe: '',
  r1: 'from: cHead\nto: gCrew\nkind: 隊長\nevent: e1\nended_by: e3',
  r2: 'from: cOld\nto: gCrew\nkind: 學徒\nended_by: e2',
  r3: 'from: cSpy\nto: gGuild\nkind: 學徒\nknown_by: [cSpy]',
  r4: 'from: cNew\nto: gCrew\nkind: 學徒\nevent: eApart',
  r5: 'from: gGuild\nto: cFoe\nkind: 敵視\napplies_to_members: from\nknown_by: [cHead]',
  r6: 'from: gCrew\nto: cFoe\nkind: 敵視\napplies_to_members: from\nknown_by: [cHead]',
};

test('let relations record when someone belongs to a group', () => {
  const index = build(CREW);
  deepStrictEqual(codes(index), []);
  const members = (position?: string) => ids(listMembers(index, get(index, 'gCrew'),
    position ? { getTime: at(index, position) } : {}).map(({ entry }) => entry)).sort();
  deepStrictEqual(members(), ['cHead', 'cNew', 'cOld', 'cSpy']);
  // Someone who has left, or for whom nothing decides it, does not count.
  deepStrictEqual([members('e1'), members('e3')], [['cHead', 'cSpy'], ['cHead', 'cSpy']]);
  const after = createTimeline(index, get(index, 'e3'), 'after')!;
  deepStrictEqual(ids(listMembers(index, get(index, 'gCrew'), { getTime: after }).map(({ entry }) => entry)),
    ['cSpy']);
  // The relation decides, although the character still names the group. The order stays.
  deepStrictEqual([ids(listAllGroups(index, get(index, 'cHead'), { getTime: at(index, 'e1') })),
    ids(listAllGroups(index, get(index, 'cHead'), { getTime: after }))], [['gGuild', 'gCrew'], ['gGuild']]);
  const takesOver = (id: string, getTime: ReturnType<typeof at>) => createInheritance(index, { getTime })
    .findInherited(get(index, id)).map(({ entry }) => entry.id);
  deepStrictEqual([takesOver('cHead', at(index, 'e1')), takesOver('cHead', after)], [['r5', 'r6'], ['r5']]);
});

test('draw and hand over memberships without giving secrets away', () => {
  const index = build(CREW);
  const graph = buildRelationGraph(index, { center: get(index, 'gGuild') });
  deepStrictEqual(graph.groups.flatMap(({ characters }) =>
    characters.map(({ entry, frame }) => [entry.id, frame?.id])),
  [['cHead', 'gGuild'], ['cSpy', 'gGuild'], ['cFoe', undefined]]);
  // The membership is the frame, so it is no line, and nothing seems hidden.
  deepStrictEqual([graph.lineCount, graph.hiddenCount], [1, 0]);
  deepStrictEqual(buildRelationGraph(index, { category: 'kinship' }).lineCount, 0);

  const lines = (viewpoint?: string) => buildContext(index, {
    ...createTask('new-chapter'), pinned: ['cSpy'], ...(viewpoint ? { viewpoint } : {}),
  }, { text: '' }).items.find(({ entry }) => entry.id === 'cSpy')!.inherited ?? [];
  strictEqual(lines().length, 2);
  match(lines().join('\n'), /群組「gGuild」的立場/);
  deepStrictEqual(lines('cHead').map((line) => line.includes('gCrew')), [true]);
  // The spy does not know what the crew thinks.
  deepStrictEqual(lines('cSpy'), []);
});

test('report memberships that lead nowhere or around in a circle', () => {
  const index = build({
    cA: '', cB: '', gA: '', gB: 'organizations: [gA]',
    r1: 'from: cA\nto: cB\nkind: 隊長', r2: 'from: gA\nto: gB\nkind: 學徒',
  });
  // The message stands where the author wrote the membership.
  deepStrictEqual(codes(index), ['r1.md membership-without-group', 'r2.md group-cycle']);
  const circle = build({ gA: '', gB: '',
    r1: 'from: gA\nto: gB\nkind: 隊長', r2: 'from: gB\nto: gA\nkind: 隊長' });
  deepStrictEqual(codes(circle), ['r1.md group-cycle']);
});

test('leave out what the author must not hand over', () => {
  const read = (edit: Partial<typeof CREW>, excluded: string[] = []) => buildContext(build({ ...CREW, ...edit }), {
    ...createTask('new-chapter'), pinned: ['cSpy'], excluded,
  }, { text: '' }).items.find(({ entry }) => entry.id === 'cSpy')!.inherited?.length ?? 0;
  strictEqual(read({}), 2);
  strictEqual(read({}, ['r5']), 1);
  strictEqual(read({ r5: CREW.r5 + '\nexternal_use: forbidden' }), 1);
  strictEqual(read({ gCrew: 'external_use: forbidden' }), 1);
  strictEqual(read({ r3: CREW.r3 + '\nexternal_use: forbidden' }), 1);
});
