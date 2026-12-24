import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { allocateEntryId, readExistingId, renderEntry } from '../core/entry';
import { ConfigError } from '../core/project-config';
import type { ProjectConfig } from '../core/project-config';
import { createMissing, ensureDirectory, inspect } from './project-files';

export interface CreatedEntry {
  id: string;
  path: string;
}

async function readTemplate(root: string, template?: string): Promise<string> {
  if (!template) {
    return '';
  }
  let path = root;
  const parts = ['.worldbook', 'templates', ...template.split('/')];
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    if (!await inspect(path, index < parts.length - 1)) {
      throw new ConfigError('template: ' + template);
    }
  }
  return readFile(path, 'utf8');
}

// Before the project index is available, discover imported IDs in configured directories.
async function rememberExisting(
  root: string,
  config: ProjectConfig,
  registry: string,
): Promise<void> {
  const known = new Set(await readdir(registry));
  const visited = new Set<string>();
  async function remember(id: string | undefined): Promise<void> {
    if (!id || known.has(id) || !/^[\p{L}\p{N}][\p{L}\p{N}_-]*_[a-z0-9]{12}$/u.test(id)) {
      return;
    }
    await createMissing(join(registry, id), '');
    known.add(id);
  }

  async function scan(relative: string): Promise<void> {
    if (visited.has(relative) || config.exclude.includes(relative)) {
      return;
    }
    visited.add(relative);
    const directory = join(root, relative);
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (item.isDirectory() && item.name !== '.git' && item.name !== '.worldbook') {
        await scan(relative + '/' + item.name);
      } else if (item.isFile() && /\.md$/i.test(item.name)) {
        const stem = item.name.slice(0, -3);
        await remember(stem);
        const body = await readFile(join(directory, item.name), 'utf8');
        await remember(readExistingId(body));
      }
    }
  }

  for (const { directory } of config.types) {
    let path = root;
    let relative = '';
    for (const part of directory.split('/')) {
      relative = relative ? relative + '/' + part : part;
      path = join(path, part);
      if (config.exclude.includes(relative) || !await inspect(path, true)) {
        break;
      }
      if (relative === directory) {
        await scan(relative);
      }
    }
  }
}

export async function createEntry(
  root: string,
  config: ProjectConfig,
  typeKey: string,
  name: string,
  nextCode?: () => string,
): Promise<CreatedEntry> {
  const type = config.types.find((item) => item.key === typeKey);
  if (!type) {
    throw new ConfigError('types');
  }
  const template = await readTemplate(root, type.template);
  const registry = await ensureDirectory(root, '.worldbook/used-ids');
  await rememberExisting(root, config, registry);
  const directory = await ensureDirectory(root, type.directory);
  const id = await allocateEntryId(type.prefix, async (candidate) => {
    // Exclusive creation serializes contenders across windows. A failed write burns the ID.
    if (!await createMissing(join(registry, candidate), '')) {
      return false;
    }
    const markdown = renderEntry(candidate, type, config.nameField, name, template);
    return createMissing(join(directory, candidate + '.md'), markdown);
  }, nextCode);
  return { id, path: join(directory, id + '.md') };
}
