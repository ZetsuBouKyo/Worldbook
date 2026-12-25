import { deepStrictEqual, strictEqual, throws } from 'node:assert';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { describeFolders, findImageOwners, planImageSearch } from '../../src/core/image-rules';
import { ConfigError, parseProjectConfig } from '../../src/core/project-config';
import { buildProjectIndex, parseEntryFile } from '../../src/core/project-index';
import { findImages } from '../../src/editor/image-files';

const PORTRAITS = 'pictures/portraits/{towns.picture_key}/{picture_key}/{looks}/**/*';

function configure(...paths: string[]) {
  return parseProjectConfig(JSON.stringify({
    schema_version: 1, project_id: 'lamp-street', language: 'zh_tw', name_field: 'name',
    types: {
      character: {
        label: '角色', prefix: 'chr', directory: 'notes/characters',
        references: { towns: { target: 'town', many: true } },
        images: paths.map((path) => ({ label: '圖', path })),
      },
      town: { label: '城鎮', prefix: 'twn', directory: 'notes/towns' },
    },
  }));
}

function plan(fields: string, ...paths: string[]) {
  const config = configure(...paths);
  const files = {
    'notes/characters/a.md': 'id: chr_a\ntype: character\n' + fields,
    'notes/towns/n.md': 'id: twn_n\ntype: town\npicture_key: north',
    'notes/towns/s.md': 'id: twn_s\ntype: town\npicture_key: south',
  };
  const index = buildProjectIndex('root', config, Object.entries(files).map(([path, text]) =>
    parseEntryFile({ path, text: '---\n' + text + '\n---\n' }, config)));
  return planImageSearch(index.entries[0]!, index);
}

async function write(t: TestContext, ...paths: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worldbook-images-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), '');
  }
  return root;
}

test('finds every look of an entry in every referenced place', async (t) => {
  const folder = 'pictures/portraits/';
  const expected = [
    folder + 'north/lamp_seller/old/default/front.PNG',
    folder + 'north/lamp_seller/young/front.jpeg',
    folder + 'south/lamp_seller/young/coat/side.webp',
  ];
  const root = await write(t, ...expected,
    folder + 'east/lamp_seller/young/front.png', folder + 'north/clock_keeper/old/front.png',
    folder + 'north/lamp_seller/child/front.png', folder + 'north/lamp_seller/young/notes.txt',
    folder + 'north/lamp_seller/young/.cache/front.png');
  // A listed look without a folder is not an error.
  const [group] = plan('picture_key: lamp_seller\nlooks: [young, old, unknown]\n' +
    'towns: [twn_n, twn_s]', PORTRAITS);
  deepStrictEqual(group!.missing, []);
  strictEqual(group!.searches.length, 6);
  const paths = async (exclude?: string[]) =>
    (await findImages(root, group!.searches, exclude)).map(({ path }) => path);
  deepStrictEqual(await paths(), expected);
  deepStrictEqual(await paths(['Pictures/Portraits/south']), expected.slice(0, 2));

  // Entries that share a key are told apart by the looks they list.
  const [old] = plan('picture_key: lamp_seller\nlooks: [old]\ntowns: [twn_n]', PORTRAITS);
  deepStrictEqual((await findImages(root, old!.searches)).map(({ path }) => path),
    expected.slice(0, 1));
});

test('matches part of a file name without its extension and lists each image once', async (t) => {
  const root = await write(t, 'pictures/scenes/market/lamp.seller_01.jpg',
    'pictures/scenes/market/lampXseller_01.jpg', 'pictures/scenes/market/clock_01.jpg');
  const [group] = plan('picture_key: [lamp.seller, LAMP.seller]', 'pictures/**/*/{picture_key}_*');
  deepStrictEqual((await findImages(root, group!.searches)).map(({ path }) => path),
    ['pictures/scenes/market/lamp.seller_01.jpg']);
  deepStrictEqual(await findImages(join(root, 'absent'), group!.searches), []);
});

test('does not follow links out of the image folders', async (t) => {
  const root = await write(t, 'pictures/own/lamp.png');
  const outside = await write(t, 'lamp.png');
  await symlink(outside, join(root, 'pictures/linked'), 'junction');
  const [group] = plan('picture_key: lamp', 'pictures/*/{picture_key}');
  deepStrictEqual((await findImages(root, group!.searches)).map(({ path }) => path),
    ['pictures/own/lamp.png']);
});

test('skips a rule whose field is empty or could widen the search', () => {
  for (const value of ['', '""', '[]', '..', 'a/b', '"a\\\\b"', '"*"', '???', '{a: b}']) {
    const [group] = plan('picture_key: ' + value, 'pictures/{picture_key}/*');
    deepStrictEqual(group, { label: '圖', searches: [], missing: ['picture_key'] }, value);
  }
  deepStrictEqual(plan('picture_key: a\nlooks: [young]\ntowns: [twn_gone]', PORTRAITS)[0]!.missing,
    ['towns.picture_key']);
  deepStrictEqual(plan('picture_key: a'), []);
});

test('rejects image paths that are unsafe, too broad or misspelled', () => {
  for (const path of [
    '../pictures/*', '/pictures/*', 'C:/pictures/*', 'pictures\\*', 'pictures//*', '*/a', '**/a',
    '{key}/a', 'pictures', 'pictures/**', 'pictures/a**/b', 'pictures/{}/a', 'pictures/{key/a',
    'pictures/{key?}/a', 'pictures/{ key }/a', 'pictures/{other.key}/a', 'pictures/{towns.}/a',
    'pictures/{towns.a.b}/a', '.git/*', '.worldbook/*',
  ]) {
    throws(() => configure(path), ConfigError, path);
  }
  strictEqual(configure().types[0]!.images.length, 0);
  strictEqual(configure(PORTRAITS).types[0]!.images.length, 1);
});

test('finds the other entries of an image with the rules of their own types', () => {
  const type = (prefix: string, ...paths: string[]) => ({
    label: prefix, prefix, directory: 'notes/' + prefix,
    images: paths.map((path) => ({ label: '圖', path })),
  });
  const config = parseProjectConfig(JSON.stringify({
    schema_version: 1, project_id: 'lamp-street', language: 'zh_tw', name_field: 'name',
    types: {
      character: type('chr', 'pictures/scenes/*/*/{picture_key}_*'),
      place: type('plc', 'pictures/scenes/{picture_key}/**/*', 'pictures/scenes/{picture_key}/**/a*'),
      note: type('nte'),
    },
  }));
  const add = (id: string, kind: string, key: string) => parseEntryFile({
    path: 'notes/' + id + '.md',
    text: `---\nid: ${id}\ntype: ${kind}\n${key && 'picture_key: ' + key}\n---\n`,
  }, config);
  const index = buildProjectIndex('root', config, [
    add('chr_a', 'character', 'lamp_seller'), add('chr_b', 'character', 'clock_keeper'),
    add('plc_a', 'place', 'market'), add('plc_b', 'place', 'market_hall'),
    add('plc_c', 'place', ''), add('nte_a', 'note', 'market'),
  ]);
  const find = (id: string, ...paths: string[]) =>
    findImageOwners(paths, index.entriesById.get(id)![0]!, index)
      .map((owners) => owners.map((owner) => owner.id));
  deepStrictEqual(find('chr_a',
    'pictures/scenes/market/north/lamp_seller_01.jpg',
    'pictures/scenes/Market_Hall/north/lamp_seller_01.jpg',
    'pictures/scenes/harbor/north/lamp_seller_01.jpg',
    'pictures/scenes/market/art.jpg',
  ), [['plc_a'], ['plc_b'], [], ['plc_a']]);
  deepStrictEqual(find('plc_a', 'pictures/scenes/market/north/lamp_seller_01.jpg',
    'pictures/scenes/market/north/deep/lamp_seller_01.jpg'), [['chr_a'], []]);
  deepStrictEqual(find('plc_a'), []);
});

test('names only the folders that differ within a group', () => {
  deepStrictEqual(describeFolders([]), []);
  deepStrictEqual(describeFolders(['a/b/x.png']), ['']);
  deepStrictEqual(describeFolders(['a/north/k/young/default/x.png', 'a/south/k/old/default/x.png']),
    ['north / k / young', 'south / k / old']);
  deepStrictEqual(describeFolders(['a/b/x.png', 'a/b/c/x.png', 'a/b/y.png']), ['', 'c', '']);
});
