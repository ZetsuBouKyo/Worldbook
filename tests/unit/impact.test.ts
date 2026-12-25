import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import type { ProjectIndex } from '../../src/core/project-index';
import { findTextMentions } from '../../src/core/text-mentions';
import {
  expandImpact, findImpact, findUnlinkedMentions,
} from '../../src/narrative/impact';
import { findInformed } from '../../src/narrative/knowledge';

const CONFIG = parseProjectConfig(`schema_version: 1
project_id: impact
language: zh_tw
name_field: title
types:
  fact:
    label: 事實
    prefix: fct
    directory: notes
    references: {needs: {target: fact, many: true}}
  character: {label: 角色, prefix: chr, directory: notes}
`);

/** Each file is `path: [ID, fields, text]`. */
function load(files: Record<string, [string, string?, string?]>): ProjectIndex {
  return buildProjectIndex('root', CONFIG, Object.entries(files).map(([path, [id, fields, text]]) =>
    parseEntryFile({
      path,
      text: `---\nid: ${id}\ntype: ${id.startsWith('chr') ? 'character' : 'fact'}\n` +
        `${fields ? fields + '\n' : ''}---\n${text ?? ''}\n`,
    }, CONFIG)));
}

const needs = (...ids: string[]) => `needs: [${ids.join(', ')}]`;

function describe(index: ProjectIndex, path: string, depth: number) {
  const changed = index.entries.find((entry) => entry.path === path)!;
  return findImpact(index, changed, depth).map((layer) =>
    layer.map(({ entry, via, more }) => [entry.path, via.path, more]));
}

test('circles end, and each entry is listed once in its nearest layer', () => {
  // b needs a, a links back to b, and d reaches a both directly and through c.
  const index = load({
    a: ['a', needs('a'), '[[b]]'], b: ['b', needs('a')], c: ['c', needs('b')],
    d: ['d', needs('c', 'a')], e: ['e', needs('d')],
  });
  deepStrictEqual(describe(index, 'a', Infinity), [
    [['b', 'a', 0], ['d', 'a', 0]],
    [['c', 'b', 0], ['e', 'd', 0]],
  ]);
  const ring = load({ a: ['a', needs('c')], b: ['b', needs('a')], c: ['c', needs('b')] });
  deepStrictEqual(describe(ring, 'a', Infinity), [[['b', 'a', 0]], [['c', 'b', 0]]]);
  deepStrictEqual(describe(load({ a: ['a', needs('a')] }), 'a', Infinity), []);
});

test('every file with a duplicate ID is listed and followed', () => {
  const index = load({
    a: ['a'], b1: ['b', needs('a')], b2: ['b', needs('a')], c: ['c', needs('b')],
  });
  deepStrictEqual(describe(index, 'a', 2), [
    [['b1', 'a', 0], ['b2', 'a', 0]], [['c', 'b1', 0]],
  ]);
  deepStrictEqual(describe(index, 'b2', 1), [[['c', 'b2', 0]]]);
});

test('the limit says how many entries follow, and one entry can be expanded', () => {
  const index = load({
    a: ['a'], b: ['b', needs('a')], c: ['c', needs('b'), '[[b]] [[a]]'], d: ['d', needs('b')],
    e: ['e', needs('d')],
  });
  deepStrictEqual(describe(index, 'a', 1), [[['b', 'a', 1], ['c', 'a', 0]]]);
  const [layer] = findImpact(index, index.entries[0]!, 1);
  const seen = new Set(['a', 'b', 'c']);
  const more = expandImpact(index, layer![0]!, seen);
  deepStrictEqual(more.map(({ entry, distance, more: count }) => [entry.path, distance, count]),
    [['d', 2, 1]]);
  strictEqual(seen.size, 3);
  // Every place that refers to the same entry can be opened on its own.
  const [direct] = findImpact(index, index.entries[1]!, 1);
  deepStrictEqual(direct![0]!.places.map(({ kind, field, line, column }) =>
    [kind, field, line, column]), [['reference', 'needs', 4, 9], ['link', undefined, 6, 3]]);
});

test('informed characters are separate, and names in the text are only for review', () => {
  const index = load({
    a: ['fct_aaaaaaaaaaa1', 'title: 弟弟失蹤\naliases: [船難, 雪]\nknown_by: [chr_b]'],
    b: ['chr_b', 'summary: 不知道船難', '下雪那天，弟弟失蹤了。\n\n[[fct_aaaaaaaaaaa1|弟弟失蹤]]'],
    c: ['c', 'title: 船難之後', '# 船難\r\n\r\n[見此](fct_aaaaaaaaaaa1.md) 與「船難」'],
  });
  const [changed] = index.entries;
  deepStrictEqual(findInformed(index, changed!).map(({ character }) => character.path), ['b']);
  deepStrictEqual(findImpact(index, changed!, 9).map((layer) => layer.map(({ entry }) => entry.path)),
    [['b']]);
  deepStrictEqual(findUnlinkedMentions(index, changed!).map(({ entry, place, term, line, column }) =>
    [entry.path, place, term, line, column]), [
    ['b', 'summary', '船難', 4, 13], ['b', 'text', '弟弟失蹤', 6, 6],
    ['c', 'field', '船難', 4, 8], ['c', 'heading', '船難', 6, 3],
    ['c', 'text', 'fct_aaaaaaaaaaa1', 8, 6], ['c', 'text', '船難', 8, 29],
  ]);
});

test('finds words by their boundaries, and tells link text from IDs', () => {
  const index = load({ a: ['ann', 'aliases: [Ann]', 'Anna met ann. [[ann#Ann|Ann (old)]] A.B AxB'] });
  const find = (...terms: string[]) => findTextMentions(index.entries, terms, () => ['aliases'])
    .map(({ term, place, column }) => [term, place, column]);
  deepStrictEqual(find('Ann'), [['ann', 'text', 10], ['Ann', 'link', 21], ['Ann', 'link', 25]]);
  deepStrictEqual(find('A.B'), [['A.B', 'text', 37]]);
  deepStrictEqual(find('met-ann', 'a/b'), []);
  deepStrictEqual(find('', ' '), []);
});

test('10,000 entries in one circle are followed without a limit', () => {
  const count = 10000;
  const id = (position: number) => 'fct_' + String((position + count) % count).padStart(12, '0');
  // Each entry needs the one before it, and every tenth one the first as well.
  const index = load(Object.fromEntries(Array.from({ length: count }, (_, position) =>
    [id(position), [id(position), needs(id(position - 1), ...(position % 10 ? [] : [id(0)]))]])));
  const start = performance.now();
  const layers = findImpact(index, index.entries[0]!, Infinity);
  const time = performance.now() - start;
  strictEqual(layers.flat().length, count - 1);
  strictEqual(new Set(layers.flat().map(({ entry }) => entry.path)).size, count - 1);
  console.log('# impact of 10,000 entries: ' + time.toFixed(0) + ' ms');
  ok(time < 5000);
});
