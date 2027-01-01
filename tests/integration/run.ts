import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { languageProfile, runInHost } from '../host';

for (const locale of languageProfile ? ['en', 'zh-tw'] : ['en']) {
  test(`activate, initialize and create entries in VS Code (${locale})`, () =>
    runInHost('integration/activation.test.js', locale, (profile) => {
      const project = join(profile, 'project');
      mkdirSync(project);
      return project;
    }));
}

test('keep a memo for each project after reopening with an empty profile', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'worldbook-reopen-'));
  try {
    const roots = ['fog-harbor', 'star-harbor'];
    for (const root of roots) {
      cpSync(join('tests/fixtures', root), join(shared, root), { recursive: true });
    }
    const workspace = join(shared, 'p1.code-workspace');
    writeFileSync(workspace, JSON.stringify({ folders: roots.map((path) => ({ path })) }));
    // Each host starts with new user data, so nothing survives except the project files.
    await runInHost('integration/memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '1' });
    await runInHost('integration/memo.test.js', 'en', () => workspace, { WORLDBOOK_TEST_SESSION: '2' });
  } finally {
    rmSync(shared, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('review the effects of a change, a rename and a proposal', () =>
  runInHost('integration/maintenance.test.js', 'en', (profile) => {
    const root = join(profile, 'fog-harbor');
    cpSync('tests/fixtures/fog-harbor', root, { recursive: true });
    return root;
  }));

test('show the place of an entry in the story', () =>
  runInHost('integration/story.test.js', 'en', (profile) => {
    const root = join(profile, 'two-harbors');
    cpSync('examples/two-harbors', root, { recursive: true });
    return root;
  }));

test('keep the writing tasks of each file apart', () =>
  runInHost('integration/tasks.test.js', 'en', (profile) => {
    const root = join(profile, 'clock-tower');
    cpSync('examples/clock-tower', root, { recursive: true });
    return root;
  }));

test('list entries with queries in the built-in preview', () =>
  runInHost('integration/query.test.js', 'en', (profile) => {
    const root = join(profile, 'clock-tower');
    cpSync('examples/clock-tower', root, { recursive: true });
    return root;
  }));

test('show the events from early to late', () =>
  runInHost('integration/timeline.test.js', 'en', (profile) => {
    const root = join(profile, 'hourglass-inn');
    cpSync('examples/hourglass-inn', root, { recursive: true });
    return root;
  }));

test('draw the relationships around an entry', () =>
  runInHost('integration/graph.test.js', 'en', (profile) => {
    const root = join(profile, 'lantern-isles');
    cpSync('examples/lantern-isles', root, { recursive: true });
    return root;
  }));

test('list the members and relationships of groups', () =>
  runInHost('integration/groups.test.js', 'en', (profile) => {
    const root = join(profile, 'night-crossing');
    cpSync('examples/night-crossing', root, { recursive: true });
    return root;
  }));

test('keep the lines of a story apart', () =>
  runInHost('integration/branches.test.js', 'en', (profile) => {
    const root = join(profile, 'echo-ferry');
    cpSync('examples/echo-ferry', root, { recursive: true });
    return root;
  }));

// One orange pixel.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

test('preview the entry in the active editor', () =>
  runInHost('integration/preview.test.js', 'en', (profile) => {
    const rule = (label: string, path: string) => ({ label, path });
    const files: Record<string, string | Buffer> = {
      '.gitignore': '/pictures/\n',
      '.worldbook/config.yaml': JSON.stringify({
        schema_version: 1, project_id: 'lamp-street', language: 'zh_tw', name_field: 'name',
        types: {
          character: {
            label: '角色', prefix: 'chr', directory: 'notes/characters',
            images: [
              rule('肖像', 'pictures/portraits/{picture_key}/{looks}/**/*'),
              rule('場景', 'pictures/scenes/*/{picture_key}_*'),
            ],
          },
          place: {
            label: '地點', prefix: 'plc', directory: 'notes/places',
            images: [rule('場景', 'pictures/scenes/{picture_key}/*')],
          },
          town: { label: '城鎮', prefix: 'twn', directory: 'notes/towns' },
        },
      }),
      'notes/characters/chr_seller.md': '---\nid: chr_seller\ntype: character\nname: 賣燈人\n' +
        'picture_key: lamp_seller\nlooks: [young, old]\n---\n\n# 賣燈人\n\n\n## 攤位\n',
      'notes/characters/chr_writer.md': '---\nid: chr_writer\ntype: character\nname: 抄寫員\n' +
        'known_by: [chr_seller, chr_nobody]\nstall:\n  2: <b>二</b>\n  1: chr_seller\n---\n\n' +
        '## 外貌\n\n| 甲 | 乙 |\n|---|--:|\n| [[chr_seller]] | [[chr_seller#攤位\\|他的攤位]] |\n\n' +
        '[[守夜人]] 與 `[[chr_seller]]`，另見[夜市](../places/plc_market.md#L3)。\n\n' +
        '<script>document.title = "ran"</script><p onclick="alert(1)">段落</p>\n\n' +
        '![圖](../../pictures/scenes/market/lamp_seller_01.png) ![遠端](https://example.com/a.png)\n\n' +
        '### 外貌\n\n~~~\n## 不是標題\n~~~\n\n<!--\n## 也不是\n-->\n\n[[chr_seller]]的事\n---\n',
      '.vscode/settings.json': '{ "worldbook.preview.loadOnlineImages": true }',
      'notes/characters/chr_keeper.md': '---\nid: chr_keeper\ntype: character\nname: 修鐘人\n' +
        'looks: [old]\n---\n',
      'notes/places/plc_market.md': '---\nid: plc_market\ntype: place\nname: 夜市\n' +
        'picture_key: market\n---\n',
      'notes/towns/twn_harbor.md': '---\nid: twn_harbor\ntype: town\nname: 燈港\n---\n',
      'pictures/portraits/lamp_seller/old/front.png': PIXEL,
      'pictures/portraits/lamp_seller/young/front.png': PIXEL,
      'pictures/portraits/clock_keeper/old/front.png': PIXEL,
      'pictures/scenes/market/lamp_seller_01.png': PIXEL,
    };
    const root = join(profile, 'lamp-street');
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return root;
  }));

for (const roots of [['fog-harbor', 'star-harbor'], ['star-harbor', 'fog-harbor']]) {
  test(`keep both P1 projects separate with ${roots[0]} first`, () =>
    runInHost('integration/multi-root.test.js', 'en', (profile) => {
      for (const root of roots) {
        cpSync(join('tests/fixtures', root), join(profile, root), { recursive: true });
      }
      const workspace = join(profile, 'p1.code-workspace');
      writeFileSync(workspace, JSON.stringify({ folders: roots.map((path) => ({ path })) }));
      return workspace;
    }, { WORLDBOOK_TEST_ROOTS: roots.join() }));
}

test('suggest the values that a type declares', () =>
  runInHost('integration/custom-fields.test.js', 'en', (profile) => {
    const root = join(profile, 'project');
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    write('.worldbook/config.yaml', [
      'schema_version: 1', 'project_id: chores', 'language: en', 'name_field: name', 'types:',
      '  chore:', '    label: Chore', '    prefix: chore', '    directory: notes/chores',
      '    search: false', '    context: false',
      '    references: {depends_on: {target: chore, many: true}}',
      '    fields:', '      status: {values: [ready, in_progress, done]}',
      '      size: {values: [small, large]}', '      tools: {values: [rope, lamp], many: true}', '',
    ].join('\n'));
    write('notes/chores/T-001.md', '---\nid: T-001\ntype: chore\nstatus: done\n---\n');
    write('notes/chores/T-002.md',
      '---\nid: T-002\ntype: chore\nstatus: ready\nvisibility: \ndepends_on: []\nsize: small # now\n---\nsize: small\n');
    return root;
  }));
