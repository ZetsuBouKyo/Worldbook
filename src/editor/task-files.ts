import { randomInt } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTaskFile, renderTaskFile, TaskFileError } from '../context/task-file';
import type { TaskFile } from '../context/task-file';
import { ensureDirectory, inspect } from './project-files';

export const TASK_DIRECTORY = '.worldbook/writing-tasks';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export interface StoredTask extends TaskFile {
  /** Name of the file in the task directory. It never changes. */
  file: string;
  /** Text of the file when it was last read or written. Missing until it is written. */
  source?: string;
}

export interface DamagedTask {
  file: string;
  /** Missing when the file could not be read at all. */
  error?: TaskFileError;
}

export interface TaskList {
  tasks: StoredTask[];
  damaged: DamagedTask[];
}

/** Another program wrote the file after it was read. */
export class TaskConflictError extends Error {}

/** A name that says nothing, because the name of the task and its entry can both change. */
export function createTaskFileName(): string {
  return 'tsk_' + Array.from(
    { length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('') + '.yaml';
}

async function findDirectory(root: string): Promise<string | undefined> {
  let path = root;
  for (const part of TASK_DIRECTORY.split('/')) {
    path = join(path, part);
    if (!await inspect(path, true)) {
      return undefined;
    }
  }
  return path;
}

/** Reads every task. A damaged file is reported and does not affect the others. */
export async function readTasks(root: string): Promise<TaskList> {
  const directory = await findDirectory(root);
  const result: TaskList = { tasks: [], damaged: [] };
  if (!directory) {
    return result;
  }
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((item) => item.isFile() && /\.yaml$/i.test(item.name)).map(({ name }) => name).sort();
  await Promise.all(names.map(async (file) => {
    try {
      const source = await readFile(join(directory, file), 'utf8');
      result.tasks.push({ file, source, ...parseTaskFile(source) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        result.damaged.push({ file, ...(error instanceof TaskFileError ? { error } : {}) });
      }
    }
  }));
  const compare = (a: { file: string }, b: { file: string }) => a.file < b.file ? -1 : 1;
  result.tasks.sort(compare);
  result.damaged.sort(compare);
  return result;
}

/** Writes a task unless the file changed since it was read, and returns its new text. */
export async function writeTask(root: string, stored: StoredTask): Promise<string> {
  const text = renderTaskFile(stored, stored.source);
  if (text === stored.source) {
    return text;
  }
  const path = join(await ensureDirectory(root, TASK_DIRECTORY), stored.file);
  if (stored.source === undefined) {
    await writeFile(path, text, { flag: 'wx' });
    return text;
  }
  if (!await inspect(path, false) || await readFile(path, 'utf8') !== stored.source) {
    throw new TaskConflictError(path);
  }
  await writeFile(path, text);
  return text;
}
