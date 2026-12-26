import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { renderContext } from '../../src/context/render-context';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import { suggestFields } from '../../src/core/field-suggestions';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findIdAt, resolveId, suggestReferences } from '../../src/core/reference-lookup';
import { findRelatedEntries } from '../../src/core/related-entries';
import { layOutGraph } from '../../src/editor/graph-layout';
import { findImpact } from '../../src/narrative/impact';
import {
  buildRelationGraph, listCenterTypes, MAX_CHARACTERS,
} from '../../src/narrative/relation-graph';
import type { GraphScope } from '../../src/narrative/relation-graph';
import { groupRelations } from '../../src/narrative/relations';
import { checkStory } from '../../src/narrative/story-check';
import { createTimeline } from '../../src/narrative/story-position';

const SOURCE = `schema_version: 1
project_id: groups
language: zh_tw
name_field: title
types:
  character: {label: 角色, prefix: chr, directory: notes, references: {organizations: {target: organization, many: true}}}
  organization: {label: 群組, prefix: org, directory: notes, references: {organizations: {target: organization, many: true}}}
  country: {label: 國度, prefix: cty, directory: notes}
  event: {label: 事件, prefix: evt, directory: notes, references: {participants: {target: character, many: true}, groups: {target: organization, many: true}, after: {target: event, many: true, story_order: true}}}
  chapter: {label: 篇章, prefix: chp, directory: notes}
  novel: {label: 小說, prefix: nov, directory: notes, references: {chapters: {target: chapter, many: true, reading_order: true}}}
  relationship:
    label: 關係
    prefix: rel
    directory: notes
    references:
      from: {target: character, also: [organization]}
      to: {target: character, also: [organization]}
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
`;
const CONFIG = parseProjectConfig(SOURCE);
const TYPES: Record<string, string> = {
  p: 'character', o: 'organization', n: 'country', e: 'event', c: 'chapter', r: 'relationship',
};

/** The first letter of an ID is its type. */
function load(files: Record<string, string>, config = CONFIG): ProjectIndex {
  return buildProjectIndex('root', config, Object.entries(files).map(([id, fields]) =>
    parseEntryFile({
      path: id, text: `---\nid: ${id}\ntype: ${TYPES[id[0]!]}\nstatus: spec\n${fields}\n---\n`,
    }, config)));
}
const get = (index: ProjectIndex, id: string) => index.entriesById.get(id)![0]!;
const relate = (from: string, to: string, rest = '') => `from: ${from}\nto: ${to}\n${rest}`;
const belong = (...ids: string[]) => `organizations: [${ids.join(', ')}]`;

test('a field with further types completes, resolves and checks all of them', () => {
  const index = load({
    p1: 'title: 甲', o1: 'title: 甲組', n1: 'title: 甲地', r1: relate('p1', 'o1'), r2: relate('n1', 'o1'),
  });
  const text = '---\ntype: relationship\nfrom: 甲\nto: o1\n---\n';
  const names = suggestReferences(text, text.indexOf('甲') + 1, index)!.items.map(({ entry }) => entry.name);
  deepStrictEqual(names.sort(), ['甲', '甲組'].sort());
  const token = findIdAt(text, text.indexOf('o1') + 1, index)!;
  deepStrictEqual([token.target, token.also], ['character', ['organization']]);
  deepStrictEqual(resolveId(index, token).map(({ id }) => id), ['o1']);
  deepStrictEqual(suggestFields('---\ntype: relationship\nfr', 27, index)!.items
    .map(({ field, target, also }) => [field, target, also]), [['from', 'character', ['organization']]]);
  deepStrictEqual(index.problems.map(({ path, diagnostics }) =>
    [path, ...diagnostics.map(({ code, id, target, also, line }) => [code, id, target, also, line])]),
  [['r2', ['reference-type-mismatch', 'n1', 'character', ['organization'], 5]]]);

  // Another entry with the same ID, but a type that does not fit, never counts.
  const copies = buildProjectIndex('root', CONFIG, [
    ['a', 'x1', 'organization', ''], ['b', 'x1', 'country', ''],
    ['c', 'r1', 'relationship', 'from: x1\n'], ['d', 'p1', 'character', ''],
  ].map(([path, id, type, rest]) =>
    parseEntryFile({ path: path!, text: `---\nid: ${id}\ntype: ${type}\n${rest}---\n` }, CONFIG)));
  const relation = copies.entries.find(({ path }) => path === 'c')!;
  deepStrictEqual(findRelatedEntries(copies, relation).map(({ entry }) => entry.path), ['a']);
  deepStrictEqual(['a', 'b'].map((path) => findImpact(
    copies, copies.entries.find((entry) => entry.path === path)!, 1).flat().map(({ entry }) => entry.path)),
  [['c'], []]);
});

test('further types that cannot be used are rejected in their line', () => {
  const reject = (from: string, to: string) => {
    const text = SOURCE.replace(from, to);
    ok(text !== SOURCE, from);
    try {
      parseProjectConfig(text);
    } catch (error) {
      const { field, reason, place } = error as ConfigError;
      return [field, reason, text.split('\n')[place!.line - 1]!.slice(place!.column - 1).slice(0, 4)];
    }
    return undefined;
  };
  const from = 'from: {target: character, also: [organization]}';
  const field = 'relationship.references.from';
  deepStrictEqual(reject(from, 'from: {target: character, also: [organization, crew]}'),
    [field + '.also[1]', 'target-unknown', 'crew']);
  deepStrictEqual(reject(from, 'from:\n        target: character\n        also:\n          - crew'),
    [field + '.also[0]', 'target-unknown', 'crew']);
  deepStrictEqual(reject(from, 'from: {target: character, also: organization}'),
    [field + '.also', 'list', 'also']);
  for (const [name, old] of [
    ['event.references.after', 'after: {target: event'],
    ['novel.references.chapters', 'chapters: {target: chapter'],
    ['relationship.references.event', 'event: {target: event'],
    ['relationship.references.ended_by', 'ended_by: {target: event'],
  ] as const) {
    deepStrictEqual(reject(old, old + ', also: [country]'), [name + '.also', 'also-marked', 'also'], name);
  }
  deepStrictEqual(reject('participants: {target: character', 'participants: {target: character, knows: true, also: [country]'),
    ['event.references.participants.also', 'also-marked', 'also']);
  // Naming the target again or nothing at all changes nothing.
  const plain = parseProjectConfig(SOURCE.replace('chapters: {target: chapter', 'chapters: {target: chapter, also: [chapter]'));
  deepStrictEqual(plain, parseProjectConfig(SOURCE.replace('chapters: {target: chapter', 'chapters: {target: chapter, also: []')));
  deepStrictEqual([plain.types, plain.warnings], [CONFIG.types, []]);
});

const CREW = {
  o1: 'title: 夜航隊', o2: 'title: 守燈的位置\n' + belong('o1'), o3: 'title: 霧稅關',
  p1: 'title: 甲\n' + belong('o2'), p2: 'title: 乙\n' + belong('o2', 'o1'), p3: 'title: 丙\n' + belong('o1'),
  p4: 'title: 丁\n' + belong('o3'), p5: 'title: 戊',
};
const members = (index: ProjectIndex, id: string) => groupRelations(index, get(index, id)).members
  .map(({ entry, via }) => entry.id + (via ? ' ' + via.id : ''));

test('members through other groups are listed once, with the group between', () => {
  const index = load({ ...CREW, o4: belong('o2'), p6: belong('o4') });
  deepStrictEqual(members(index, 'o1'), ['o2', 'p2', 'p3', 'o4 o2', 'p1 o2', 'p6 o4']);
  deepStrictEqual(members(index, 'o2'), ['o4', 'p1', 'p2', 'p6 o4']);
  deepStrictEqual(members(index, 'p1'), []);
  // Direct members are not repeated among the other references.
  deepStrictEqual(groupRelations(index, get(index, 'o1')).related, []);
  deepStrictEqual(checkStory(index), []);
});

test('a group that belongs to itself is an error, and still lists its members', () => {
  const index = load({ ...CREW, o1: belong('o2'), o5: belong('o5'), o6: belong('o5') });
  deepStrictEqual(checkStory(index).map(({ path, diagnostics }) => [path, ...diagnostics.map(
    ({ code, field, id, names, line, related }) => [code, field, id, names, line, related!.length])]), [
    ['o1', ['group-cycle', 'organizations', 'o2', ['o1', '守燈的位置', 'o1'], 5, 1]],
    ['o5', ['group-cycle', 'organizations', 'o5', ['o5', 'o5'], 5, 0]],
  ]);
  deepStrictEqual(members(index, 'o1'), ['o2', 'p2', 'p3', 'p1 o2']);
  deepStrictEqual(members(index, 'o2'), ['o1', 'p1', 'p2', 'p3 o1']);
  deepStrictEqual(members(index, 'o5'), ['o6']);
  strictEqual(buildRelationGraph(index, { center: get(index, 'o1') }).characterCount, 3);
});

const RELATED = {
  ...CREW,
  r1: relate('p5', 'o1', 'title: 舊怨\nkind: 敵視'), r2: relate('o3', 'o1', 'title: 追查令\nkind: 追查'),
  r3: relate('p1', 'p5', 'title: 舊識\nkind: 信任'),
};

test('relations of groups are listed at both ends, but not for members', () => {
  const index = load(RELATED);
  const read = (id: string) => groupRelations(index, get(index, id)).relationships
    .map(({ kind, isOutgoing, others }) => [kind, isOutgoing, ...others.map((other) => other.id)]);
  deepStrictEqual(read('o1'), [['敵視', false, 'p5'], ['追查', false, 'o3']]);
  deepStrictEqual(read('o3'), [['追查', true, 'o1']]);
  deepStrictEqual(read('p5'), [['敵視', true, 'o1'], ['信任', false, 'p1']]);
  deepStrictEqual(read('p1'), [['信任', true, 'p5']]);
  deepStrictEqual([read('p3'), read('p4'), read('o2')], [[], [], []]);
});

test('the background names groups by the same rules as characters', () => {
  const run = (files: Record<string, string>, change: Partial<ContextTask> = {}, currentPath?: string) => {
    const task = { ...createTask(), ...change };
    const index = load(files);
    const result = buildContext(index, task, { text: '', ...(currentPath ? { currentPath } : {}) });
    return renderContext(result, task, 'zh_tw').split('\n').filter((line) => line.includes(' → '));
  };
  const pinned = ['r1', 'r2'];
  deepStrictEqual(run(RELATED, { pinned }).sort(), ['戊 → 夜航隊，敵視', '霧稅關 → 夜航隊，追查'].sort());
  deepStrictEqual(run({ ...RELATED, o3: 'title: 霧稅關\nexternal_use: forbidden' }, { pinned }),
    ['戊 → 夜航隊，敵視']);
  const known = { r1: RELATED.r1 + '\nknown_by: [p5]', r2: RELATED.r2 + '\nknown_by: [p5]' };
  deepStrictEqual(run({ ...RELATED, ...known, o3: 'title: 霧稅關\nknown_by: [p4]' },
    { pinned, viewpoint: 'p5' }), ['戊 → 夜航隊，敵視']);
  // A relation is part of a scene when both ends appear in it, whichever type they have.
  const scene = {
    ...RELATED, e1: 'participants: [p5]\ngroups: [o1]', e2: 'participants: [p5]',
    c1: 'scenes: [{events: [e1]}]', c2: 'scenes: [{events: [e2]}]',
  };
  deepStrictEqual(run(scene, {}, 'c1'), ['戊 → 夜航隊，敵視']);
  deepStrictEqual(run(scene, {}, 'c2'), []);
});

test('groups at the end of a relation are drawn, apart from characters', () => {
  const index = load(RELATED);
  const show = (id?: string, options: GraphScope = {}) => {
    const graph = buildRelationGraph(index, { ...options, ...(id ? { center: get(index, id) } : {}) });
    return [
      graph.groups.map(({ characters, lines }) => characters.map(({ entry, distance, frame }) =>
        entry.id + distance + (frame ? frame.id : '')).join(' ') + ' | ' + lines.map(({ ends }) =>
        ends.map((end) => end.id).join('-')).sort().join(' ')).join(' / '),
      graph.characterCount, [...graph.otherCounts],
    ];
  };
  ok(listCenterTypes(index).includes('organization'));
  deepStrictEqual(show(), ['o10 p51 o31 p12 | o1-o3 o1-p5 p1-p5', 2, [['organization', 2]]]);
  // Members through o2 belong here too. o2 itself is a frame, and members get no lines.
  deepStrictEqual(show('o1'),
    ['p11o2 p21o2 p31o1 p51 o31 | o1-o3 o1-p5 p1-p5', 4, [['organization', 1]]]);
  deepStrictEqual(show('o2'), ['p11o2 p21o2 | ', 2, []]);
  deepStrictEqual(show('p5'), ['p50 o11 p11 | o1-p5 p1-p5', 2, [['organization', 1]]]);
  strictEqual(buildRelationGraph(index).unrelatedCount, 3);

  const { groups, hub } = buildRelationGraph(index, { center: get(index, 'o1') });
  const layout = layOutGraph(groups, () => ['敵視'], hub!.path);
  deepStrictEqual(layout.frames.map(({ path }) => path), ['o1', 'o2']);
  deepStrictEqual([layout.spokes.length, layout.lines.length, layout.cards.length], [0, 3, 5]);
});

test('a group in the middle shows its own relations at the story position', () => {
  const index = load({
    ...CREW, e1: '', e2: 'after: [e1]', r1: relate('p5', 'o1', 'event: e1\nended_by: e1'),
    r2: relate('o3', 'o1', 'event: e2'), r4: relate('o1', ''),
  });
  const at = (id: string) => {
    const graph = buildRelationGraph(index, {
      center: get(index, 'o1'), getTime: createTimeline(index, get(index, id))!,
    });
    return [graph.groups.flatMap(({ lines }) => lines.map(({ ends }) => ends.map((end) => end.id).join('-'))),
      graph.hiddenCount, graph.broken.map(({ entry, cause }) => entry.id + ' ' + cause)];
  };
  deepStrictEqual(at('e1'), [['o1-p5'], 1, ['r4 empty']]);
  deepStrictEqual(at('e2'), [['o1-o3'], 1, ['r4 empty']]);
});

test('groups count for the limit', () => {
  const files: Record<string, string> = { p0: '' };
  for (let position = 1; position <= 120; position++) {
    const id = (position % 2 ? 'o' : 'p') + position;
    files[id] = '';
    files['r' + position] = relate('p0', id);
  }
  const graph = buildRelationGraph(load(files));
  strictEqual(graph.groups.flatMap(({ characters }) => characters).length, MAX_CHARACTERS);
  deepStrictEqual([graph.characterCount, [...graph.otherCounts]], [61, [['organization', 60]]]);
});

test('new projects accept groups at both ends and inside other groups', () => {
  const config = parseProjectConfig(readFileSync('templates/config.yaml', 'utf8'));
  const type = (key: string) => config.types.find((item) => item.key === key)!;
  strictEqual(type('organization').label, '群組');
  deepStrictEqual(type('organization').references.map(({ field, target }) => [field, target]),
    [['organizations', 'organization']]);
  deepStrictEqual(type('relationship').references.slice(0, 2).map(({ target, also }) => [target, also]),
    [['character', ['organization']], ['character', ['organization']]]);
});
