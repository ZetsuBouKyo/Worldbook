import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseProjectConfig } from '../core/project-config';
import type { ProjectConfig } from '../core/project-config';
import { cleanReplyFormat, REPLY_FORMAT } from '../core/reply-format';

export class ProjectPathError extends Error {}

export async function inspect(path: string, directory: boolean): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (directory ? !stat.isDirectory() : !stat.isFile()) {
      throw new ProjectPathError(path);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

// Check each component before descending so a pre-existing link cannot redirect writes.
export async function ensureDirectory(root: string, relative: string): Promise<string> {
  let path = root;
  for (const part of relative.split('/')) {
    path = join(path, part);
    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await inspect(path, true)) {
        throw error;
      }
    }
  }
  return path;
}

export async function createMissing(path: string, content: string): Promise<boolean> {
  try {
    await writeFile(path, content, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && await inspect(path, false)) {
      return false;
    }
    throw error;
  }
}

export async function readProject(root: string): Promise<ProjectConfig | undefined> {
  const dir = join(root, '.worldbook');
  const file = join(dir, 'config.yaml');
  if (!await inspect(dir, true) || !await inspect(file, false)) {
    return undefined;
  }
  return parseProjectConfig(await readFile(file, 'utf8'));
}

/** Ignores case, because some file systems treat both spellings as one folder. */
function isExcluded(config: ProjectConfig, directory: string): boolean {
  const name = directory.toLowerCase();
  return config.exclude.some((item) => item.toLowerCase() === name);
}

/** Lists Markdown files in the given directories as root-relative paths, skipping links. */
async function listFiles(
  root: string,
  config: ProjectConfig,
  directories: readonly string[],
): Promise<string[]> {
  const files: string[] = [];
  const visited = new Set<string>();

  async function scan(relative: string): Promise<void> {
    if (visited.has(relative) || isExcluded(config, relative)) {
      return;
    }
    visited.add(relative);
    for (const item of await readdir(join(root, relative), { withFileTypes: true })) {
      const path = relative + '/' + item.name;
      if (item.isDirectory() && item.name !== '.git' && item.name !== '.worldbook') {
        await scan(path);
      } else if (item.isFile() && /\.md$/i.test(item.name)) {
        files.push(path);
      }
    }
  }

  for (const directory of directories) {
    let path = root;
    let relative = '';
    for (const part of directory.split('/')) {
      relative = relative ? relative + '/' + part : part;
      path = join(path, part);
      if (isExcluded(config, relative) || !await inspect(path, true)) {
        break;
      }
      if (relative === directory) {
        await scan(relative);
      }
    }
  }
  return files;
}

function isInside(path: string, directories: readonly string[]): boolean {
  return directories.some((directory) => path.startsWith(directory + '/'));
}

function getEntryDirectories({ types }: ProjectConfig): string[] {
  return types.map(({ directory }) => directory);
}

export function listEntryFiles(root: string, config: ProjectConfig): Promise<string[]> {
  return listFiles(root, config, getEntryDirectories(config));
}

export function isEntryFile(
  root: string,
  config: ProjectConfig,
  relative: string,
): Promise<boolean> {
  return isListed(root, config, getEntryDirectories(config), relative);
}

/** Lists the files that only queries read. Files in the directory of a type are never among them. */
export async function listQueryPages(root: string, config: ProjectConfig): Promise<string[]> {
  const files = new Set<string>();
  for (const directory of config.queryDirectories) {
    try {
      (await listFiles(root, config, [directory])).forEach((path) => files.add(path));
    } catch (error) {
      // A link or a file in place of the folder leaves the queries empty. The entries still work.
      if (!(error instanceof ProjectPathError)) {
        throw error;
      }
    }
  }
  return [...files].filter((path) => !isInside(path, getEntryDirectories(config)));
}

export async function isQueryPage(
  root: string,
  config: ProjectConfig,
  relative: string,
): Promise<boolean> {
  return !isInside(relative, getEntryDirectories(config)) &&
    isListed(root, config, config.queryDirectories, relative);
}

/** Applies the rules of listFiles to one path. */
async function isListed(
  root: string,
  config: ProjectConfig,
  directories: readonly string[],
  relative: string,
): Promise<boolean> {
  if (!/\.md$/i.test(relative) || !isInside(relative, directories)) {
    return false;
  }
  const parts = relative.split('/');
  for (let depth = 1; depth < parts.length; depth++) {
    const directory = parts.slice(0, depth).join('/');
    if (['.git', '.worldbook'].includes(parts[depth - 1]!) || isExcluded(config, directory)) {
      return false;
    }
  }
  try {
    for (let depth = 1; depth <= parts.length; depth++) {
      if (!await inspect(join(root, ...parts.slice(0, depth)), depth < parts.length)) {
        return false;
      }
    }
    return true;
  } catch (error) {
    if (error instanceof ProjectPathError) {
      return false;
    }
    throw error;
  }
}

const REPLY_FORMAT_PATH = ['.worldbook', 'templates', REPLY_FORMAT];

/** Returns the text to hand over, or nothing when the project has no format. */
export async function readReplyFormat(root: string): Promise<string> {
  try {
    for (let depth = 1; depth <= REPLY_FORMAT_PATH.length; depth++) {
      const path = join(root, ...REPLY_FORMAT_PATH.slice(0, depth));
      if (!await inspect(path, depth < REPLY_FORMAT_PATH.length)) {
        return '';
      }
    }
    return cleanReplyFormat(await readFile(join(root, ...REPLY_FORMAT_PATH), 'utf8'));
  } catch (error) {
    if (error instanceof ProjectPathError) {
      return '';
    }
    throw error;
  }
}

/** Creates the bundled format when it is missing, and returns its path. */
export async function ensureReplyFormat(root: string, bundled: string): Promise<string> {
  const directory = await ensureDirectory(root, REPLY_FORMAT_PATH.slice(0, -1).join('/'));
  const path = join(directory, REPLY_FORMAT);
  await createMissing(path, await readFile(join(bundled, REPLY_FORMAT), 'utf8'));
  return path;
}

export async function initializeProject(
  root: string,
  bundled: string,
): Promise<{ config: ProjectConfig; created: number }> {
  let config = await readProject(root);
  const source = (await readFile(join(bundled, 'config.yaml'), 'utf8'))
    .replace('__PROJECT_ID__', randomUUID());
  const defaults = parseProjectConfig(source);
  let created = 0;
  if (!config) {
    const dir = await ensureDirectory(root, '.worldbook');
    if (await createMissing(join(dir, 'config.yaml'), source)) {
      created++;
    }
    config = await readProject(root);
    if (!config) {
      throw new ProjectPathError(dir);
    }
  }
  const templates = await ensureDirectory(root, '.worldbook/templates');
  // Only copy resources declared by the bundled manifest, never a user-supplied source.
  for (const template of [...defaults.types.map((type) => type.template), REPLY_FORMAT]) {
    if (!template) {
      continue;
    }
    const body = await readFile(join(bundled, template), 'utf8');
    if (await createMissing(join(templates, template), body)) {
      created++;
    }
  }
  for (const path of ['.worldbook/presets', 'notes/proposals', 'notes/views']) {
    await ensureDirectory(root, path);
  }
  for (const type of config.types) {
    await ensureDirectory(root, type.directory);
  }
  return { config, created };
}
