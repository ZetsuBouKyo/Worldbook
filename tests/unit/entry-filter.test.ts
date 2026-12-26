import { deepStrictEqual } from 'node:assert';
import { test } from 'node:test';
import { filterEntries, listTags } from '../../src/core/entry-filter';
import type { EntryFilter } from '../../src/core/entry-filter';
import { searchEntries } from '../../src/core/entry-search';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { groupRelations } from '../../src/narrative/relations';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: filter
language: zh_tw
name_field: title
types:
  country: {label: 國度, prefix: cty, directory: notes}
  organization: {label: 組織, prefix: org, directory: notes}
  character:
    label: 角色
    prefix: chr
    directory: notes
    references:
      countries: {target: country, many: true}
      organizations: {target: organization, many: true}
  relationship:
    label: 關係
    prefix: rel
    directory: notes
    references: {from: {target: character}, to: {target: character}}
`);
const TYPES: Record<string, string> = {
  cty: 'country', org: 'organization', chr: 'character', rel: 'relationship',
};

const load = (entries: Record<string, string>) =>
  buildProjectIndex('root', CONFIG, Object.entries(entries).map(([id, fields]) => parseEntryFile({
    path: id, text: `---\nid: ${id}\ntype: ${TYPES[id.slice(0, 3)]}\n${fields}\n---\n`,
  }, CONFIG)));

test('filters combine kinds, and work together with a search', () => {
  const index = load({
    cty_fog: 'title: 霧港\nstatus: spec',
    chr_a: 'title: 送信人\nstatus: spec\nname_status: temporary\ntags: [港口, 2024]\ncountries: [cty_fog]',
    chr_b: 'title: 送報人\nstatus: draft\ntags: 港口',
    chr_c: 'title: 守燈人\nstatus: draft\nhome: {place: cty_fog}\ntags: {a: 1}',
  });
  deepStrictEqual(index.problems, []);
  deepStrictEqual(listTags(index), ['2024', '港口']);
  const ids = (filter: EntryFilter, query = '') =>
    searchEntries(index, query, filterEntries(index, filter)).map(({ entry }) => entry.id).sort();
  deepStrictEqual(ids({}), ['chr_a', 'chr_b', 'chr_c', 'cty_fog']);
  deepStrictEqual(ids({ types: ['character'], statuses: ['spec', 'idea'] }), ['chr_a']);
  deepStrictEqual(ids({ tags: ['港口'] }), ['chr_a', 'chr_b']);
  deepStrictEqual(ids({ tags: ['港口'] }, '送報'), ['chr_b']);
  deepStrictEqual(ids({ nameStatuses: ['temporary'] }), ['chr_a']);
  // The custom ID is only a reference in a declared field.
  deepStrictEqual(ids({ refersTo: 'cty_fog' }), ['chr_a']);
  deepStrictEqual(ids({ tags: ['沒有'] }), []);
});

test('relations show their direction and other end, and organizations their members', () => {
  const index = load({
    org_a: 'title: 守夜會', chr_a: 'title: 甲\norganizations: [org_a]', chr_b: 'title: 乙',
    rel_a: 'title: 甲信任乙\nkind: 信任\nfrom: chr_a\nto: chr_b', rel_b: 'from: chr_b\nto: chr_a',
    rel_c: 'kind: 懷疑\nfrom: chr_a',
  });
  const read = (id: string) => {
    const { relationships, members, related } =
      groupRelations(index, index.entriesById.get(id)![0]!);
    return {
      relationships: relationships.map(({ entry, others, isOutgoing, kind }) =>
        [entry.id, isOutgoing, kind, ...others.map((other) => other.id)]),
      members: members.map(({ entry }) => entry.id),
      related: related.map(({ entry, kind }) => [entry.id, kind]),
    };
  };
  deepStrictEqual(read('chr_a'), {
    relationships: [
      ['rel_a', true, '信任', 'chr_b'], ['rel_b', false, undefined, 'chr_b'], ['rel_c', true, '懷疑'],
    ],
    members: [], related: [['org_a', 'reference']],
  });
  deepStrictEqual(read('chr_b').relationships,
    [['rel_a', false, '信任', 'chr_a'], ['rel_b', true, undefined, 'chr_a']]);
  deepStrictEqual(read('org_a'), { relationships: [], members: ['chr_a'], related: [] });
  // The relation itself still lists both ends as references.
  deepStrictEqual(read('rel_a').related, [['chr_a', 'reference'], ['chr_b', 'reference']]);
});
