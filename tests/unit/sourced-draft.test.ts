import { strictEqual } from 'node:assert';
import { posix } from 'node:path';
import { test } from 'node:test';
import { renderSourcedDraft } from '../../src/core/sourced-draft';

const directory = 'notes/content/characters';

test('keeps the quoted words and links back to the line', () => {
  const draft = renderSourcedDraft(directory, 'zh_tw',
    { path: 'notes/日記 (一)/a#b.md', label: '日記 [一]', line: 12 },
    { quote: '# 他說：\r\n\r\n「*別*回頭」' });
  strictEqual(draft, [
    '> # 他說：\n>\n> 「*別*回頭」',
    '來源：[日記 \\[一\\]](../../%E6%97%A5%E8%A8%98%20%28%E4%B8%80%29/a%23b.md#L12)',
    '## 猜想（未定案）',
  ].join('\n\n'));
  const target = /\]\(([^#]+)#L12\)/.exec(draft)![1]!;
  strictEqual(posix.join(directory, decodeURIComponent(target)), 'notes/日記 (一)/a#b.md');
});

test('links to a whole page and follows the project language', () => {
  strictEqual(renderSourcedDraft(directory, 'en',
    { path: 'notes/lore/events/evt_a.md', label: 'Lights out' }, { idea: ' Who was at sea? ' }),
  'Who was at sea?\n\nSource: [Lights out](../../lore/events/evt_a.md)\n\n' +
    '## Guesses (not settled)');
});
