import { deepStrictEqual } from 'node:assert';
import { test } from 'node:test';
import { readProperties } from '../../src/core/properties';

test('properties keep the order and the spelling of the front matter', () => {
  const text = (key: string, value: string) => ({ key, value: { text: value } });
  deepStrictEqual(readProperties([
    'name: "送信人"', '2: 0012', '1: 1.10', 'born: 2019-03-01', 'empty:', 'open: yes',
    'note: |', '  第一行', '  第二行', 'list: [甲, [乙], {丙: 丁}]', 'none: []',
    'nested:', '  b: &b {x: 1}', '  a: *b', 'loop: &loop [*loop]',
  ].join('\r\n')), [
    text('name', '送信人'), text('2', '0012'), text('1', '1.10'), text('born', '2019-03-01'),
    text('empty', ''), text('open', 'yes'), text('note', '第一行\n第二行'),
    {
      key: 'list',
      value: { items: [{ text: '甲' }, { items: [{ text: '乙' }] }, { fields: [text('丙', '丁')] }] },
    },
    { key: 'none', value: { items: [] } },
    {
      key: 'nested',
      value: {
        fields: [
          { key: 'b', value: { fields: [text('x', '1')] } },
          { key: 'a', value: { fields: [text('x', '1')] } },
        ],
      },
    },
    { key: 'loop', value: { items: [{ text: '*loop' }] } },
  ]);
  deepStrictEqual(readProperties(''), []);
});
