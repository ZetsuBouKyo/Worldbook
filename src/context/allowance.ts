import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import type { ContextTask } from './task';

export interface Allowance {
  /** The same project, in which the allowed entries only need a confirmation. */
  index: ProjectIndex;
  /** The allowed entries that would otherwise be forbidden, as they are in that index. */
  allowed: IndexedEntry[];
}

/**
 * Lifts the limit for the named entries alone. All other forbidden entries stay forbidden, and so
 * does an ID that several entries share, because the author can only have meant one of them.
 */
export function allowEntries(index: ProjectIndex, ids: Iterable<string>): Allowance {
  const lifted = new Map([...ids].flatMap((id): [string, IndexedEntry][] => {
    const [entry, ...others] = index.entriesById.get(id) ?? [];
    return entry?.externalUse === 'forbidden' && !others.length
      ? [[id, { ...entry, externalUse: 'confirm' }]]
      : [];
  }));
  if (!lifted.size) {
    return { index, allowed: [] };
  }
  const entriesById = new Map(index.entriesById);
  lifted.forEach((entry, id) => entriesById.set(id, [entry]));
  return {
    index: {
      ...index, entriesById, entries: index.entries.map((entry) => lifted.get(entry.id) ?? entry),
    },
    allowed: [...lifted.values()],
  };
}

/** Allowed entries count as pinned for now. The task that is stored does not change. */
export function pinAllowed(task: ContextTask, allowed: readonly IndexedEntry[]): ContextTask {
  const ids = allowed.map(({ id }) => id);
  return ids.length
    ? {
        ...task,
        pinned: [...new Set([...task.pinned, ...ids])],
        excluded: task.excluded.filter((id) => !ids.includes(id)),
      }
    : task;
}
