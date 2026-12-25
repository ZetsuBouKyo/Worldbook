import { ok, strictEqual } from 'node:assert';
import { test } from 'node:test';
import { renameEntry } from '../../src/core/rename';
import type { Rename } from '../../src/core/rename';

const RENAME: Rename = {
  nameField: 'title', name: '白潮港', nameStatus: 'confirmed', formerName: '霧港',
};

function apply(fields: string, change: Partial<Rename> = {}): string | undefined {
  const markdown = '---\n' + fields + '---\n\n# 霧港\n';
  const edit = renameEntry(markdown, { ...RENAME, ...change });
  if (!edit) {
    return undefined;
  }
  const result = markdown.slice(0, edit.start) + edit.text + markdown.slice(edit.end);
  ok(result.endsWith('---\n\n# 霧港\n'));
  return result.slice(4, -'---\n\n# 霧港\n'.length);
}

test('renaming changes only the name fields and keeps comments', () => {
  strictEqual(apply('id: a # 永久\ntitle: "霧港" # 港口\nname_status: temporary\ncustom:  [1,  2]\n'),
    'id: a # 永久\ntitle: 白潮港 # 港口\nname_status: confirmed\ncustom:  [1,  2]\n' +
    'former_names: [霧港]\n');
  strictEqual(apply('title: 霧港\nname_status: temporary\nformer_names: [霧灣]\n'),
    'title: 白潮港\nname_status: confirmed\nformer_names: [霧灣, 霧港]\n');
  strictEqual(apply('title: 霧港\nformer_names:\n  - 霧灣\n  # 舊稱\n'),
    'title: 白潮港\nformer_names:\n  - 霧港\n  - 霧灣\n  # 舊稱\nname_status: confirmed\n');
  strictEqual(apply('title: 霧港\nformer_names:\nname_status: temporary\n'),
    'title: 白潮港\nformer_names: [霧港]\nname_status: confirmed\n');
  strictEqual(apply('title: 霧港\r\nid: a\r\n'),
    'title: 白潮港\r\nid: a\r\nname_status: confirmed\r\nformer_names: [霧港]\r\n');
});

test('names that YAML could misread are quoted, and known former names are not repeated', () => {
  strictEqual(apply('title:\nid: a\n', { name: 'No: 1', formerName: undefined }),
    'title: "No: 1"\nid: a\nname_status: confirmed\n');
  strictEqual(apply('title: x\nformer_names: []\n', { name: 'true', formerName: '港, [舊]' }),
    'title: "true"\nformer_names: ["港, [舊]"]\nname_status: confirmed\n');
  strictEqual(apply('title: 霧港\nformer_names: [霧港]\nname_status: temporary\n'),
    'title: 白潮港\nformer_names: [霧港]\nname_status: confirmed\n');
});

test('nothing is changed when the result would not be certain', () => {
  strictEqual(apply('title: &name 霧港\ncopy: *name\n'), undefined);
  strictEqual(apply('title: [霧港]\n'), undefined);
  strictEqual(apply('title: 霧港\nformer_names: {a: 1}\n', { formerName: '霧港' }), undefined);
  strictEqual(apply('title: [\n'), undefined);
  strictEqual(renameEntry('# 沒有欄位\n', RENAME), undefined);
});
