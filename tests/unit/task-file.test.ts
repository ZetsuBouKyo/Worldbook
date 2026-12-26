import { deepStrictEqual, match, rejects, strictEqual, throws } from 'node:assert';
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createTask } from '../../src/context/task';
import type { ContextTask } from '../../src/context/task';
import {
  isUntouched, parseTaskFile, renderTaskFile, TaskFileError,
} from '../../src/context/task-file';
import type { TaskFile } from '../../src/context/task-file';
import {
  createTaskFileName, readTasks, TASK_DIRECTORY, TaskConflictError, writeTask,
} from '../../src/editor/task-files';

const full: ContextTask = {
  mode: 'refine', overrides: { depth: 0, matchText: false, candidateLimit: 5, backgroundLimit: 900 },
  instruction: '第一行：# 不是註解\n第二行', limits: { free: '天氣', propose: '', keep: '結局' },
  position: 'chp_a', positionSide: 'before', viewpoint: 'chr_a',
  pinned: ['fct_a', 'fct_b'], required: ['fct_c'], excluded: ['chr_b'], summarized: ['fct_a'],
  sectionOrder: ['people', 'world', 'time', 'other'], capacity: { total: 16000, reserved: 0 },
  attachments: ['notes/圖.png'],
};
const file = (change: Partial<TaskFile> = {}): TaskFile =>
  ({ name: '擴寫第一場', owner: { entry: 'chp_a' }, task: full, ...change });

function temp(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'worldbook-tasks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a task reads back the same, with every field or with none', () => {
  deepStrictEqual(parseTaskFile(renderTaskFile(file())), file());
  const plain = file({ name: 'true', owner: { path: 'notes/場景.md' }, task: createTask() });
  deepStrictEqual(parseTaskFile(renderTaskFile(plain)), plain);
  strictEqual(renderTaskFile(plain), 'name: "true"\npath: notes/場景.md\nmode: new-character\n');
});

test('a change keeps comments, line endings and unknown fields', () => {
  const source = '# 我的筆記\r\nname: 甲\r\nentry: chp_a\r\nmode: new-chapter # 篇章\r\n' +
    'later: [1, 2]\r\npinned: [fct_a]\r\n';
  const read = parseTaskFile(source);
  strictEqual(renderTaskFile(read, source), source);
  const changed = renderTaskFile(
    { ...read, task: { ...read.task, pinned: [], position: 'evt_a' } }, source);
  strictEqual(changed, '# 我的筆記\r\nname: 甲\r\nentry: chp_a\r\nmode: new-chapter # 篇章\r\n' +
    'later: [1, 2]\r\nposition: evt_a\r\n');
});

test('a value that cannot be used names its field and line', () => {
  const base = 'name: 甲\nentry: chp_a\nmode: new-chapter\n';
  const wrong: [string, string | undefined, number][] = [
    [base + 'depth: -1\n', 'depth', 4], [base + 'pinned: fct_a\n', 'pinned', 4],
    [base + 'max_tokens: 0\n', 'max_tokens', 4], [base + 'match_text: 1\n', 'match_text', 4],
    [base + 'limits: {free: [1]}\n', 'limits.free', 4], [base + 'position_side: never\n', 'position_side', 4],
    [base + 'section_order: [sky]\n', 'section_order', 4],
    [base + 'model_capacity: {reserved: 1}\n', 'model_capacity.total', 4],
    [base + 'path: notes/a.md\n', 'path', 4], ['name: 甲\nmode: new-chapter\n', 'entry', 1],
    ['entry: chp_a\nmode: new-chapter\n', 'name', 1], ['name: 甲\nentry: chp_a\n', 'mode', 1],
    ['name: 甲\npinned: [\n', undefined, 3], ['- 甲\n', undefined, 1], ['', undefined, 1],
  ];
  for (const [source, field, line] of wrong) {
    throws(() => parseTaskFile(source), (error) => {
      deepStrictEqual(error instanceof TaskFileError && [error.field, error.line], [field, line], source);
      return true;
    });
  }
});

test('a task cannot point outside the project', () => {
  const read = (field: string) => () => parseTaskFile('name: 甲\nmode: new-chapter\n' + field);
  for (const path of ['../a.png', 'notes/../../a.png', '/a.png', 'C:/a.png', 'notes\\a.png']) {
    throws(read('entry: a\nimages: [\'' + path + '\']\n'), TaskFileError, path);
    throws(read('path: \'' + path + '\'\n'), TaskFileError, path);
  }
});

test('only a task with choices of the author counts as changed', () => {
  strictEqual(isUntouched(createTask()), true);
  strictEqual(isUntouched({ ...createTask(), position: undefined }), true);
  strictEqual(isUntouched({ ...createTask(), pinned: ['a'] }), false);
  strictEqual(isUntouched(createTask('new-chapter')), false);
});

test('tasks are kept as separate files, and a damaged one does not affect the others', async (t) => {
  const root = temp(t);
  deepStrictEqual(await readTasks(root), { tasks: [], damaged: [] });
  deepStrictEqual(readdirSync(root), []);
  const stored = { file: createTaskFileName(), ...file() };
  match(stored.file, /^tsk_[a-z0-9]{12}\.yaml$/);
  const source = await writeTask(root, stored);
  const directory = join(root, TASK_DIRECTORY);
  writeFileSync(join(directory, 'broken.yaml'), 'name: [\n');
  writeFileSync(join(directory, 'notes.txt'), 'x');
  const { tasks, damaged } = await readTasks(root);
  deepStrictEqual(tasks, [{ ...stored, source }]);
  deepStrictEqual(damaged.map((item) => [item.file, item.error?.field]), [['broken.yaml', undefined]]);
  strictEqual(readFileSync(join(directory, 'broken.yaml'), 'utf8'), 'name: [\n');
});

test('a file that another program changed or removed is not overwritten', async (t) => {
  const root = temp(t);
  const stored = { file: createTaskFileName(), ...file() };
  const source = await writeTask(root, stored);
  const path = join(root, TASK_DIRECTORY, stored.file);
  const next = { ...stored, source, name: '新名稱' };
  writeFileSync(path, source + '# 別處的改動\n');
  await rejects(writeTask(root, next), TaskConflictError);
  strictEqual(readFileSync(path, 'utf8'), source + '# 別處的改動\n');
  rmSync(path);
  await rejects(writeTask(root, next), TaskConflictError);
  deepStrictEqual(readdirSync(join(root, TASK_DIRECTORY)), []);
});

test('tasks are not written through a file in place of the folder', async (t) => {
  const root = temp(t);
  mkdirSync(join(root, '.worldbook'));
  writeFileSync(join(root, TASK_DIRECTORY), 'x');
  await rejects(writeTask(root, { file: createTaskFileName(), ...file() }));
  await rejects(readTasks(root));
});
