import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { createTask } from '../../src/context/task';
import { suggestFields } from '../../src/core/field-suggestions';
import { suggestValues } from '../../src/core/fixed-values';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { createInheritance } from '../../src/narrative/inherited';
import { groupRelations } from '../../src/narrative/relations';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline } from '../../src/narrative/story-position';

const CONFIG = `schema_version: 1
project_id: inherited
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
    shared_values: {hostility: {label: 敵對, min: 0, max: 100}}
`;

function build(files: Record<string, string>, settings = CONFIG): ProjectIndex {
  const config = parseProjectConfig(settings);
  return buildProjectIndex('root', config, Object.entries(files).map(([id, text]) => {
    const type = { c: 'character', g: 'organization', e: 'event', r: 'relationship' }[id[0]!];
    return parseEntryFile({
      path: id + '.md', text: `---\nid: ${id}\ntype: ${type}\nstatus: spec\n${text}\n---\n`,
    }, config);
  }));
}

/** A crew with a watch inside, and the customs with an office inside. */
const PEOPLE = {
  gCrew: '', gWatch: 'organizations: [gCrew]', gCustoms: '', gOffice: 'organizations: [gCustoms]',
  cPilot: 'organizations: [gCrew]', cBoy: 'organizations: [gWatch]', cSister: 'organizations: [gWatch]',
  cClerk: 'organizations: [gOffice]', cSailor: '',
};

const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;

/** Lines such as `r1 both gCustoms (gCrew) [cClerk]`. */
function list(index: ProjectIndex, id: string, at?: string): string[] {
  const getTime = at === undefined ? undefined : createTimeline(index, get(index, at));
  return createInheritance(index, { getTime }).findInherited(get(index, id)).map((item) => [
    item.entry.id, item.isMutual ? 'both' : item.isOutgoing ? 'to' : 'from',
    item.others.map((other) => other.id).join(), '(' + item.group.id + ')',
    ...(item.members!.length ? ['[' + item.members!.map((other) => other.id).join(' ') + ']'] : []),
    ...(item.isPartial ? ['partial'] : []), ...(item.isOnlyMembers ? ['only members'] : []),
  ].join(' '));
}

test('read which members a relation applies to', () => {
  const index = build({
    ...PEOPLE,
    r1: 'from: gCrew\nto: gCustoms\napplies_to_members: both',
    r2: 'from: gCrew\nto: gCustoms\napplies_to_members: all',
    r3: 'from: cPilot\nto: gCustoms\napplies_to_members: from',
    r4: 'from: gCrew\nto: cSailor\napplies_to_members: from',
    r5: 'from: gCrew\nto: gCustoms\napplies_to_members:',
    r6: 'from: missing\nto: gCustoms\napplies_to_members: from',
    cOdd: 'applies_to_members: from',
  });
  deepStrictEqual(['r1', 'r2', 'r4', 'r5'].map((id) => get(index, id).appliesToMembers?.ends),
    ['both', undefined, 'from', undefined]);
  deepStrictEqual([...index.problems, ...checkStory(index)].flatMap(({ path, diagnostics }) =>
    diagnostics.map(({ code, field }) => [path, code, field].join(' '))).sort(), [
    'cOdd.md members-without-relation applies_to_members',
    'r2.md field-invalid applies_to_members',
    'r3.md members-without-group applies_to_members',
    'r6.md reference-missing from',
  ]);
  const suggest = (marked: string) => suggestValues(marked.replace('¦', ''), marked.indexOf('¦'), index);
  const relation = '---\ntype: relationship\napplies_to_members: ';
  deepStrictEqual(suggest(relation + '¦\n---\n')!.items, ['from', 'to', 'both']);
  deepStrictEqual(suggest(relation + 'b¦\n---\n')!.items, ['both']);
  strictEqual(suggest('---\ntype: character\napplies_to_members: ¦\n---\n'), undefined);
  deepStrictEqual(suggestFields('---\ntype: relationship\nappl', 27, index)!.items,
    [{ field: 'applies_to_members', shape: 'value' }]);
});

test('take over relations through several groups', () => {
  const index = build({
    ...PEOPLE, r1: 'from: gCrew\nto: gCustoms\nkind: 敵視\nmutual: true\napplies_to_members: both',
  });
  deepStrictEqual(list(index, 'cBoy'), ['r1 both gCustoms (gCrew) [gOffice cClerk]']);
  deepStrictEqual(list(index, 'gWatch'), ['r1 both gCustoms (gCrew) [gOffice cClerk]']);
  deepStrictEqual(list(index, 'cClerk'), ['r1 both gCrew (gCustoms) [cPilot gWatch cBoy cSister]']);
  deepStrictEqual([list(index, 'gCrew'), list(index, 'cSailor')], [[], []]);
  // The group itself lists its relation directly, with everyone it reaches.
  const { relationships, inherited } = groupRelations(index, get(index, 'gCrew'));
  deepStrictEqual([relationships[0]!.members!.map(({ id }) => id), inherited],
    [['gOffice', 'cClerk'], []]);

  const single = (ends: string) => build({
    ...PEOPLE, r1: 'from: gCustoms\nto: gCrew\nkind: 通緝' + (ends && '\napplies_to_members: ' + ends),
  });
  deepStrictEqual([list(single('to'), 'cBoy'), list(single('to'), 'cClerk')],
    [['r1 from gCustoms (gCrew)'], []]);
  deepStrictEqual([list(single('from'), 'cBoy'), list(single('from'), 'cClerk')],
    [[], ['r1 to gCrew (gCustoms)']]);
  // Without the field, nothing changes.
  deepStrictEqual([list(single(''), 'cBoy'), list(single(''), 'cClerk')], [[], []]);
});

test('prefer the more specific relation of the same kind', () => {
  const group = 'from: gCrew\nto: gCustoms\nkind: 敵視\nmutual: true\nhostility: 10\napplies_to_members: both';
  const index = build({
    ...PEOPLE, r1: group,
    r2: 'from: cPilot\nto: gCustoms\nkind: 敵視\nmutual: true\nhostility: 100',
    r3: 'from: cSister\nto: gCustoms\nkind: 敵視\nmutual: true\nhostility: 0',
    r4: 'from: cBoy\nto: gCustoms\nkind: 好奇',
    r5: 'from: cBoy\nto: cClerk\nkind: 敵視\nmutual: true\nhostility: 0',
  });
  deepStrictEqual([list(index, 'cPilot'), list(index, 'cSister')], [[], []]);
  // Another kind changes nothing, and one person of the other group does not speak for the rest.
  deepStrictEqual(list(index, 'cBoy'), ['r1 both gCustoms (gCrew) [gOffice]']);
  deepStrictEqual(list(index, 'cClerk'), ['r1 both gCrew (gCustoms) [gWatch]']);
  const replaces = (id: string, relation: string) => groupRelations(index, get(index, id)).relationships
    .find(({ entry }) => entry.id === relation)!.replaces?.map((entry) => entry.id);
  deepStrictEqual([replaces('cPilot', 'r2'), replaces('gCustoms', 'r3'), replaces('cBoy', 'r5'),
    replaces('cBoy', 'r4'), replaces('gCrew', 'r1')], [['r1'], ['r1'], ['r1'], undefined, undefined]);

  // Without a kind, nobody can say whether two relations are about the same.
  const plain = build({
    ...PEOPLE, r1: 'from: gCrew\nto: gCustoms\napplies_to_members: from', r2: 'from: cPilot\nto: gCustoms',
  });
  deepStrictEqual(list(plain, 'cPilot'), ['r1 to gCustoms (gCrew)']);
});

test('compare relations of groups with each other', () => {
  const crew = 'from: gCrew\nto: gCustoms\nkind: 敵視\napplies_to_members: from';
  const nested = build({
    ...PEOPLE, r1: crew, r2: 'from: gWatch\nto: gCustoms\nkind: 敵視\napplies_to_members: from',
  });
  // The smaller group knows its members better.
  deepStrictEqual([list(nested, 'cBoy'), list(nested, 'cPilot')],
    [['r2 to gCustoms (gWatch)'], ['r1 to gCustoms (gCrew)']]);
  deepStrictEqual(groupRelations(nested, get(nested, 'gWatch')).relationships[0]!.replaces!
    .map(({ id }) => id), ['r1']);
  // Two groups side by side contradict each other, which only the author can decide.
  const both = build({
    ...PEOPLE, gGuild: '', cPilot: 'organizations: [gCrew, gGuild]', r1: crew,
    r2: 'from: gGuild\nto: gCustoms\nkind: 敵視\napplies_to_members: from',
  });
  deepStrictEqual(list(both, 'cPilot').sort(), ['r1 to gCustoms (gCrew)', 'r2 to gCustoms (gGuild)']);
  // A relation from one side only replaces its own direction.
  const oneWay = build({
    ...PEOPLE, r1: 'from: gCrew\nto: gCustoms\nkind: 敵視\nmutual: true\napplies_to_members: both',
    r2: 'from: cPilot\nto: gCustoms\nkind: 敵視',
  });
  deepStrictEqual(list(oneWay, 'cPilot'), ['r1 from gCustoms (gCrew) [gOffice cClerk] partial']);
  // Groups that contain each other still end.
  const circle = build({
    ...PEOPLE, gCrew: 'organizations: [gWatch]', r1: crew,
    r2: 'from: gWatch\nto: gCustoms\nkind: 敵視\napplies_to_members: from',
  });
  deepStrictEqual(list(circle, 'cBoy').length, 2);
});

test('leave fields of the same name to projects that declared them', () => {
  const files = {
    ...PEOPLE, e1: 'after: [e2]\nloop_start: e2', e2: 'after: [e1]',
    r1: 'from: gCrew\nto: gCustoms\napplies_to_members: cPilot',
  };
  const index = build(files, CONFIG
    .replace('after: {', 'loop_start: {target: event}, after: {')
    .replace('      event: {', '      applies_to_members: {target: character}\n      event: {'));
  deepStrictEqual([get(index, 'e1').loopStart, get(index, 'r1').appliesToMembers], [undefined, undefined]);
  deepStrictEqual([list(index, 'cPilot'), index.problems], [[], []]);
  deepStrictEqual(checkStory(index).flatMap(({ diagnostics }) => diagnostics.map(({ code }) => code)),
    ['story-order-cycle']);
});

test('taking over relations brings no further entries into the background', () => {
  const run = (line: string) => buildContext(
    build({ ...PEOPLE, r1: 'from: gCrew\nto: gCustoms\nkind: 敵視' + line }),
    { ...createTask('new-chapter'), pinned: ['cBoy'] }, { text: '' });
  const [without, taken] = [run(''), run('\napplies_to_members: both')];
  deepStrictEqual(taken.items.map(({ entry }) => entry.id), without.items.map(({ entry }) => entry.id));
  const count = ({ items }: typeof taken) =>
    items.find(({ entry }) => entry.id === 'cBoy')!.inherited?.length ?? 0;
  deepStrictEqual([count(without), count(taken)], [0, 1]);
});

test('follow the times of the relation of the group', () => {
  const index = build({
    ...PEOPLE, e1: '', e2: 'after: [e1]', e3: 'after: [e2]', e4: 'after: [e3]', eApart: '',
    r1: 'from: gCrew\nto: gCustoms\nkind: 敵視\nevent: e2\nended_by: e4\napplies_to_members: from',
    r2: 'from: cPilot\nto: gCustoms\nkind: 敵視\nevent: e3',
    r3: 'from: cSister\nto: gCustoms\nkind: 敵視\nevent: eApart',
  });
  const [inherited] = createInheritance(index).findInherited(get(index, 'cBoy'));
  deepStrictEqual([inherited!.start!.id, inherited!.end!.id], ['e2', 'e4']);
  // Before the pilot has reasons of their own, those of the crew count.
  deepStrictEqual([list(index, 'cPilot', 'e2').length, list(index, 'cPilot', 'e3').length], [1, 0]);
  // Nothing says when the other one begins, so both are listed.
  strictEqual(list(index, 'cSister', 'e3').length, 1);
  strictEqual(list(index, 'cSister').length, 0);
  match(list(index, 'cBoy', 'e3')[0]!, /^r1 to gCustoms/);
});
