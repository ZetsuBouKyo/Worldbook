import { strictEqual } from 'node:assert';
import { test } from 'node:test';
import { renderMemoItem } from '../../src/core/memo';

test('writes one dated line that links back to where the author stopped', () => {
  const date = new Date(2027, 0, 5, 0, 30);
  strictEqual(renderMemoItem(date, ' 下次決定\r\n紅色信封的寄件人 ',
    { path: 'notes/a b.md', label: 'notes/a b.md', line: 3 }),
  '- 2027-01-05 下次決定 紅色信封的寄件人 ([notes/a b.md](../notes/a%20b.md#L3))');
  strictEqual(renderMemoItem(date, '休息'), '- 2027-01-05 休息');
});
