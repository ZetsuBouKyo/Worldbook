import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isImageFile, removeExtension } from '../core/image-rules';
import type { PathStep } from '../core/image-rules';

export interface ImageFile {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  /** Changes when the file is overwritten, so that an old picture is not shown again. */
  version: number;
}

async function list(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    // The folder may not exist yet, or may be moved while the search runs.
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return [];
    }
    throw error;
  }
}

/**
 * Finds images by walking only the folders that match. Git ignore rules do not apply, because
 * authors often keep large images out of the repository. Links and hidden folders are skipped.
 */
export async function findImages(
  root: string,
  searches: readonly (readonly PathStep[])[],
  exclude: readonly string[] = [],
): Promise<ImageFile[]> {
  const found = new Set<string>();
  const excluded = new Set(exclude.map((path) => path.toLowerCase()));

  async function walk(folder: string, steps: readonly PathStep[]): Promise<void> {
    const [step, ...rest] = steps;
    if (step === undefined) {
      return;
    }
    if (step === 'any-folders') {
      await walk(folder, rest);
    }
    for (const item of await list(join(root, folder))) {
      const path = folder ? folder + '/' + item.name : item.name;
      if (item.isDirectory()) {
        if (item.name.startsWith('.') || excluded.has(path.toLowerCase())) {
          continue;
        }
        if (step === 'any-folders') {
          await walk(path, steps);
        } else if (rest.length && step.test(item.name)) {
          await walk(path, rest);
        }
      } else if (item.isFile() && step !== 'any-folders' && !rest.length &&
          isImageFile(item.name) && step.test(removeExtension(item.name))) {
        found.add(path);
      }
    }
  }

  for (const steps of searches) {
    await walk('', steps);
  }
  const files = await Promise.all([...found].map(async (path) => {
    try {
      return { path, version: (await lstat(join(root, path))).mtimeMs };
    } catch {
      return undefined;
    }
  }));
  return files.filter((file) => file !== undefined)
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
