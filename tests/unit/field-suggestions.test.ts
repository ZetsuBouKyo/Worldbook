import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { test } from 'node:test';
import { suggestFields } from '../../src/core/field-suggestions';
import { ProjectIndexes } from '../../src/editor/project-indexes';

const load = async () => (await new ProjectIndexes().get(join('tests/fixtures', 'fog-harbor')))!;

test('suggests the fields that the type can have and the entry does not', async () => {
  const index = await load();
  // The mark ¦ shows the cursor.
  const run = (marked: string) =>
    suggestFields(marked.replace('¦', ''), marked.indexOf('¦'), index);
  const names = (marked: string) => run(marked)?.items.map(({ field }) => field);

  deepStrictEqual(run('---\ntype: event\npar¦\n---\n'), {
    start: 16, end: 19, items: [{ field: 'participants', target: 'character', shape: 'many' }],
  });
  // The front matter may still be open, and the rest of a word is replaced.
  deepStrictEqual(run('---\r\ntype: event\r\npar¦tic')!.end, 24);
  deepStrictEqual(names('---\ntype: event\nparticipants: []\npar¦\n---\n'), []);
  deepStrictEqual(names('---\ntype: character\npar¦\n---\n'), []);
  deepStrictEqual(names('---\ntype: event\nKNOWN¦\n---\n'), ['known_by']);
  const all = names('---\ntype: event\n¦\n---\n')!;
  strictEqual(all[0], 'participants');
  ok(all.includes('external_use') && all.includes(index.config.nameField));
  ok(!all.includes('type') && !all.includes('summary_hash') && !all.includes('__proto__'));

  for (const text of [
    'par¦', '---\ntype: event\n---\npar¦', '---\ntype: ev¦\n---\n',
    '---\ntype: event\n  par¦\n---\n',
    '---\ntype: event\n- par¦\n---\n', '---\ntype: event\npar¦: []\n---\n',
    '---\ntype: event\n# par¦\n---\n', '¦---\ntype: event\n---\n',
  ]) {
    strictEqual(names(text), undefined, text);
  }
});
