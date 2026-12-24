import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildProjectIndex } from '../core/project-index';
import type { EntrySource, ProjectIndex } from '../core/project-index';
import { listEntryFiles, readProject } from './project-files';

async function loadIndex(root: string): Promise<ProjectIndex | undefined> {
  const config = await readProject(root);
  if (!config) {
    return undefined;
  }
  const sources: EntrySource[] = [];
  for (const path of await listEntryFiles(root, config)) {
    try {
      sources.push({ path, text: await readFile(join(root, path), 'utf8') });
    } catch (error) {
      // A file removed during the scan is gone; any other failure is reported for that file only.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        sources.push({ path });
      }
    }
  }
  return buildProjectIndex(root, config, sources);
}

/** Caches one index per workspace root in memory. Everything here can be rebuilt from disk. */
export class ProjectIndexes {
  private readonly cache = new Map<string, Promise<ProjectIndex | undefined>>();

  /** Resolves to undefined when the root has no Worldbook configuration. */
  get(root: string): Promise<ProjectIndex | undefined> {
    return this.cache.get(root) ?? this.rebuild(root);
  }

  rebuild(root: string): Promise<ProjectIndex | undefined> {
    const pending = loadIndex(root);
    this.cache.set(root, pending);
    const forget = () => {
      // A newer rebuild may already have replaced this one.
      if (this.cache.get(root) === pending) {
        this.cache.delete(root);
      }
    };
    void pending.then((index) => index ?? forget(), forget);
    return pending;
  }

  clear(): void {
    this.cache.clear();
  }
}
