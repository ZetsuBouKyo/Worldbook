import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectConfig } from '../core/project-config';
import { buildProjectIndex, parseEntryFile } from '../core/project-index';
import type { EntryFile, ProjectIndex } from '../core/project-index';
import { isEntryFile, listEntryFiles, readProject } from './project-files';

/** Returns the text of a file with unsaved edits, or undefined to read it from disk. */
export type ReadUnsaved = (path: string) => string | undefined;

interface LoadedProject {
  config: ProjectConfig;
  files: ReadonlyMap<string, EntryFile>;
  index: ProjectIndex;
}

const CONFIG_PATHS = ['.worldbook', '.worldbook/config.yaml'];

function isWithin(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory + '/');
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Caches one index per workspace root in memory. Everything here can be rebuilt from disk. */
export class ProjectIndexes {
  private readonly cache = new Map<string, Promise<LoadedProject | undefined>>();

  constructor(private readonly readUnsaved: ReadUnsaved = () => undefined) {}

  /** Resolves to undefined when the root has no Worldbook configuration. */
  async get(root: string): Promise<ProjectIndex | undefined> {
    return (await (this.cache.get(root) ?? this.store(root, this.load(root))))?.index;
  }

  async rebuild(root: string): Promise<ProjectIndex | undefined> {
    return (await this.store(root, this.load(root)))?.index;
  }

  /** Rereads only the given root-relative paths, after any earlier work on the same root. */
  async update(root: string, paths: readonly string[]): Promise<ProjectIndex | undefined> {
    const previous = this.cache.get(root);
    if (!previous || paths.some((path) => CONFIG_PATHS.includes(path))) {
      return this.rebuild(root);
    }
    const next = previous.then((project) => project && this.apply(root, project, paths));
    return (await this.store(root, next))?.index;
  }

  delete(root: string): void {
    this.cache.delete(root);
  }

  clear(): void {
    this.cache.clear();
  }

  private store(
    root: string,
    pending: Promise<LoadedProject | undefined>,
  ): Promise<LoadedProject | undefined> {
    this.cache.set(root, pending);
    const forget = () => {
      // Newer work may already have replaced this one.
      if (this.cache.get(root) === pending) {
        this.cache.delete(root);
      }
    };
    void pending.then((project) => project ?? forget(), forget);
    return pending;
  }

  private async load(root: string): Promise<LoadedProject | undefined> {
    const config = await readProject(root);
    if (!config) {
      return undefined;
    }
    const files = new Map<string, EntryFile>();
    for (const path of await listEntryFiles(root, config)) {
      const file = await this.read(root, config, path);
      if (file) {
        files.set(path, file);
      }
    }
    return { config, files, index: buildProjectIndex(root, config, files.values()) };
  }

  private async apply(
    root: string,
    project: LoadedProject,
    paths: readonly string[],
  ): Promise<LoadedProject | undefined> {
    const { config } = project;
    const files = new Map(project.files);
    for (const path of new Set(paths)) {
      if (!config.types.some(({ directory }) =>
        isWithin(path, directory) || isWithin(directory, path))) {
        continue;
      }
      // Moving or deleting a folder may be reported once, without its files.
      if (await isDirectory(join(root, path)) ||
          [...files.keys()].some((file) => file.startsWith(path + '/'))) {
        return this.load(root);
      }
      const file = await isEntryFile(root, config, path)
        ? await this.read(root, config, path)
        : undefined;
      if (file) {
        files.set(path, file);
      } else {
        files.delete(path);
      }
    }
    return { config, files, index: buildProjectIndex(root, config, files.values()) };
  }

  private async read(
    root: string,
    config: ProjectConfig,
    path: string,
  ): Promise<EntryFile | undefined> {
    const file = join(root, path);
    try {
      const text = this.readUnsaved(file) ?? await readFile(file, 'utf8');
      return parseEntryFile({ path, text }, config);
    } catch (error) {
      // A file removed during the scan is gone; any other failure is reported for that file only.
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? undefined
        : parseEntryFile({ path }, config);
    }
  }
}
