import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildContext } from '../../src/context/build-context';
import { chooseEntry, createTask } from '../../src/context/task';
import { searchEntries } from '../../src/core/entry-search';
import { hashBody } from '../../src/core/summary-hash';
import { createEntry, TemplateMissingError } from '../../src/editor/entry-files';
import { readProject } from '../../src/editor/project-files';
import { ProjectIndexes } from '../../src/editor/project-indexes';
import { buildHandoff, findLeaks } from '../../src/export/handoff';

test('the example project is valid and shows what its guide describes', async () => {
  const index = (await new ProjectIndexes().get('examples/clock-tower'))!;
  deepStrictEqual(index.problems, []);
  strictEqual(new Set(index.entries.map(({ type }) => type)).size, index.config.types.length);
  strictEqual(index.entries.some(({ body }) => body.includes('雙胞胎')), false);

  deepStrictEqual(searchEntries(index, 'lamp').map(({ entry, key }) => [entry.name, key]),
    [['賣燈人', 'name_en']]);

  const rule = index.entries.find(({ name }) => name === '敲鐘的規矩')!;
  strictEqual(rule.summaryHash, hashBody(rule.body));
  const secret = index.entries.find(({ externalUse }) => externalUse === 'forbidden')!;
  const mender = index.entries.find(({ name }) => name === '修鐘人')!;
  const task = {
    ...chooseEntry(createTask('new-chapter'), secret.id, 'pinned'), viewpoint: mender.id,
  };
  const result = buildContext(index, task, { text: '停擺之夜，修鐘人又聽見黃銅鑰匙的聲音。' });
  const names = result.items.map(({ entry }) => entry.name);
  ok(names.includes('停擺之夜') && names.includes('敲鐘的規矩'));
  deepStrictEqual(result.omitted.filter(({ entry }) => entry === secret).map(({ cause }) => cause),
    ['external-forbidden']);
  const handoff = buildHandoff(index, task, result, []);
  deepStrictEqual(findLeaks(index, handoff), []);
  strictEqual(handoff.task.includes(secret.name), false);
});

test('every type of a copied example accepts an unnamed entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-example-'));
  try {
    cpSync('examples/clock-tower', root, { recursive: true });
    const config = (await readProject(root))!;
    for (const { key } of config.types) {
      const { path } = await createEntry(root, config, key, '');
      ok(readFileSync(path, 'utf8').includes('name_status: unnamed'));
    }
    rmSync(join(root, '.worldbook/templates/character.md'));
    await rejects(createEntry(root, config, 'character', ''), TemplateMissingError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
