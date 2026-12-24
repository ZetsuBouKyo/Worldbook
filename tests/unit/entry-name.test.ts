import { strictEqual } from 'node:assert';
import { test } from 'node:test';
import { getEntryName } from '../../src/core/entry-name';

test('uses the project name field independently of the editor language', () => {
  const fields = Object.freeze({ name_zh_tw: '送信人', name_en: 'Courier' });
  strictEqual(getEntryName('chr_7km2x9qp4n8h', fields, 'name_zh_tw'), '送信人');
  strictEqual(getEntryName('chr_7km2x9qp4n8h', fields, 'name_en'), 'Courier');
});

test('keeps an unnamed entry identifiable without changing the source', () => {
  const id = 'chr_7km2x9qp4n8h';
  for (const name of [undefined, null, '   ', 42]) {
    const fields = Object.freeze({ label: name });
    strictEqual(getEntryName(id, fields, 'label'), id);
  }
});
