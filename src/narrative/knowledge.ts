import type { KnowledgeRecord } from '../core/knowledge-fields';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';

export interface Knowledge extends KnowledgeRecord {
  /** Where it comes from: a field marked with `knows`, or `known_by`. */
  source: 'participant' | 'record';
}

/**
 * Lists what characters make of an entry. Those in a field marked with `knows` know it fully,
 * unless `known_by` says something else about them.
 */
export function listKnowledge(index: ProjectIndex, entry: IndexedEntry): Knowledge[] {
  const records = entry.knownBy ?? [];
  const fields = index.config.types.find(({ key }) => key === entry.type)?.references
    .filter(({ isKnown }) => isKnown).map(({ field }) => field) ?? [];
  const participants = new Map(entry.references.filter(({ field }) => fields.includes(field))
    .flatMap(({ values }) => values).map((value) => [value.id, value]));
  return [
    ...[...participants.values()].filter(({ id }) => !records.some((record) => record.id === id))
      .map((value) => ({
        ...value, as: 'knows' as const, strength: 100, source: 'participant' as const,
      })),
    ...records.map((record) => ({ ...record, source: 'record' as const })),
  ];
}

/**
 * Whether a character knows the text of an entry. The last record counts. Anything but knowing
 * is `unknown`, because the text would tell them the truth.
 */
export function getAwareness(
  index: ProjectIndex, entry: IndexedEntry, character: string,
): 'known' | 'unknown' | 'unrecorded' {
  const last = listKnowledge(index, entry).filter(({ id }) => id === character).at(-1);
  if (last) {
    return last.as === 'knows' && last.strength > 0 && !last.isInvalid ? 'known' : 'unknown';
  }
  // Participants alone do not say that nobody else knows.
  return entry.knownBy ? 'unknown' : 'unrecorded';
}

/** Characters with some knowledge of the entry, once for each record. */
export function findInformed(
  index: ProjectIndex, entry: IndexedEntry,
): { character: IndexedEntry; knowledge: Knowledge }[] {
  return listKnowledge(index, entry).flatMap((knowledge) =>
    resolveId(index, { id: knowledge.id }).map((character) => ({ character, knowledge })));
}
