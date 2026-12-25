import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  allocateEntryId, isGeneratedId, readExistingId, readTemplate, renderEntry,
} from '../core/entry';
import type { EntryTemplate } from '../core/entry';
import { ConfigError } from '../core/project-config';
import type { ProjectConfig } from '../core/project-config';
import { createMissing, ensureDirectory, inspect, listEntryFiles } from './project-files';

/** A type names a template file that the project does not have. */
export class TemplateMissingError extends Error {
  constructor(readonly template: string) {
    super(template);
  }
}

/** The fields at the start of a template are not valid YAML, or not a list of fields. */
export class TemplateFieldsError extends Error {
  constructor(readonly template: string) {
    super(template);
  }
}

export interface CreatedEntry {
  id: string;
  path: string;
}

async function loadTemplate(root: string, template?: string): Promise<EntryTemplate> {
  if (!template) {
    return { fields: '', body: '' };
  }
  let path = root;
  const parts = ['.worldbook', 'templates', ...template.split('/')];
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    if (!await inspect(path, index < parts.length - 1)) {
      throw new TemplateMissingError(template);
    }
  }
  const read = readTemplate(await readFile(path, 'utf8'));
  if (!read) {
    throw new TemplateFieldsError(template);
  }
  return read;
}

// Read the disk instead of a cached index, which could miss IDs added by other programs.
async function rememberExisting(
  root: string,
  config: ProjectConfig,
  registry: string,
): Promise<void> {
  const known = new Set(await readdir(registry));
  async function remember(id: string | undefined): Promise<void> {
    if (!id || known.has(id) || !isGeneratedId(id)) {
      return;
    }
    await createMissing(join(registry, id), '');
    known.add(id);
  }

  for (const path of await listEntryFiles(root, config)) {
    await remember(basename(path).slice(0, -3));
    await remember(readExistingId(await readFile(join(root, path), 'utf8')));
  }
}

export async function createEntry(
  root: string,
  config: ProjectConfig,
  typeKey: string,
  name: string,
  nextCode?: () => string,
  idea = '',
): Promise<CreatedEntry> {
  const type = config.types.find((item) => item.key === typeKey);
  if (!type) {
    throw new ConfigError('types');
  }
  const { fields, body } = await loadTemplate(root, type.template);
  const content = [idea.trim(), body].filter(Boolean).join('\n\n');
  const registry = await ensureDirectory(root, '.worldbook/used-ids');
  await rememberExisting(root, config, registry);
  const directory = await ensureDirectory(root, type.directory);
  const id = await allocateEntryId(type.prefix, async (candidate) => {
    // Exclusive creation serializes contenders across windows. A failed write burns the ID.
    if (!await createMissing(join(registry, candidate), '')) {
      return false;
    }
    const markdown = renderEntry(candidate, type, config.nameField, name, content, fields);
    return createMissing(join(directory, candidate + '.md'), markdown);
  }, nextCode);
  return { id, path: join(directory, id + '.md') };
}
