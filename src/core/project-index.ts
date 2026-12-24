import { parseEntry } from './entry-parser';
import type { EntryDiagnostic, ParsedEntry } from './entry-parser';
import type { ProjectConfig } from './project-config';

export interface EntrySource {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  /** Undefined when the file exists but could not be read. */
  text?: string;
}

export interface IndexedEntry extends ParsedEntry {
  path: string;
}

export interface FileProblem {
  path: string;
  diagnostics: EntryDiagnostic[];
}

export interface ProjectIndex {
  /** Identifies the workspace root. Copied projects can share a project ID but not a root. */
  root: string;
  projectId: string;
  entries: readonly IndexedEntry[];
  /** Every entry using an ID. More than one means a duplicate, which is never resolved here. */
  entriesById: ReadonlyMap<string, readonly IndexedEntry[]>;
  problems: readonly FileProblem[];
}

export function buildProjectIndex(
  root: string,
  config: ProjectConfig,
  sources: readonly EntrySource[],
): ProjectIndex {
  const entries: IndexedEntry[] = [];
  const entriesById = new Map<string, IndexedEntry[]>();
  const problems: FileProblem[] = [];
  // Directory listing order varies by file system, so sort without depending on the locale.
  const sorted = [...sources].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const { path, text } of sorted) {
    if (text === undefined) {
      problems.push({ path, diagnostics: [{ code: 'file-unreadable', line: 1, column: 1 }] });
      continue;
    }
    const { entry, diagnostics } = parseEntry(text, config);
    if (diagnostics.length) {
      problems.push({ path, diagnostics });
    }
    if (entry) {
      const indexed = { ...entry, path };
      entries.push(indexed);
      const matches = entriesById.get(entry.id);
      if (matches) {
        matches.push(indexed);
      } else {
        entriesById.set(entry.id, [indexed]);
      }
    }
  }
  return { root, projectId: config.projectId, entries, entriesById, problems };
}
