import type { KnowledgeRecord } from '../core/knowledge-fields';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { getKnowledgeTarget } from '../core/knowledge-fields';
import { resolveId } from '../core/reference-lookup';
import { compareStoryOrder } from './story-order';
import { isReached } from './story-position';
import type { StoryTime, Timeline } from './story-position';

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
 * What a character makes of an entry at the story position:
 * - `known`: they know the truth.
 * - `belief`: they only have their own version, which `knowledge` holds.
 * - `later`: they learn of it only after the position, or may do so.
 * - `undecided`: the story order does not say which record counts.
 * - `unknown`, `unrecorded`: somebody else is recorded, or nobody.
 */
export interface Awareness {
  state: 'known' | 'belief' | 'later' | 'undecided' | 'unknown' | 'unrecorded';
  knowledge?: Knowledge;
}

/** The entry where a record begins. Undefined when the ID does not stand for a single one. */
export function getStart(
  index: ProjectIndex, { since }: Pick<Knowledge, 'since'>,
): IndexedEntry | undefined {
  const matches = since
    ? resolveId(index, { id: since.id, target: getKnowledgeTarget(index.config, 'since') })
    : [];
  return matches.length === 1 ? matches[0] : undefined;
}

/** When a record begins, seen from the story position. Without an event it always applied. */
export function getStartTime(
  index: ProjectIndex, record: Pick<Knowledge, 'since'>, getTime: Timeline,
): StoryTime {
  const start = getStart(index, record);
  return !record.since ? 'past' : start && getTime(start).time || 'undecided';
}

/** Finds the one record that no other follows. Records without an event come before the rest. */
export function findLatest<T extends Pick<Knowledge, 'since'>>(
  index: ProjectIndex, records: readonly T[],
): T | undefined {
  const dated = records.filter(({ since }) => since);
  if (!dated.length) {
    return records.at(-1);
  }
  const starts = new Set(dated.map((record) => getStart(index, record)!));
  const last = starts.size === 1 ? [...starts][0] : [...starts].find((start) => {
    const earlier = new Set(compareStoryOrder(index, start).earlier);
    return [...starts].every((other) => other === start || earlier.has(other));
  });
  return last && dated.filter((record) => getStart(index, record) === last).at(-1);
}

/** Without a story position, the last record in the list counts. */
export function getAwareness(
  index: ProjectIndex, entry: IndexedEntry, character: string, getTime?: Timeline,
): Awareness {
  const records = listKnowledge(index, entry).filter(({ id }) => id === character);
  if (!records.length) {
    // Participants alone do not say that nobody else knows.
    return { state: entry.knownBy ? 'unknown' : 'unrecorded' };
  }
  // Nobody can say what a damaged record was meant to change.
  if (records.some(({ isInvalid }) => isInvalid)) {
    return { state: 'unknown' };
  }
  let knowledge = records.at(-1);
  if (getTime) {
    const times = records.map((record) => record.source === 'participant'
      ? getTime(entry).time ?? 'past'
      : getStartTime(index, record, getTime));
    if (times.includes('undecided')) {
      return { state: 'undecided' };
    }
    const reached = records.filter((_, position) => isReached(times[position]));
    if (!reached.length) {
      // What only another line of the story would teach them stays unknown.
      return { state: times.every((time) => time === 'excluded') ? 'unknown' : 'later' };
    }
    knowledge = findLatest(index, reached);
  }
  if (!knowledge) {
    return { state: 'undecided' };
  }
  if (knowledge.as === 'knows') {
    return knowledge.strength > 0 ? { state: 'known', knowledge } : { state: 'unknown' };
  }
  return knowledge.belief ? { state: 'belief', knowledge } : { state: 'unknown' };
}

/** Characters with some knowledge of the entry, once for each record. */
export function findInformed(
  index: ProjectIndex, entry: IndexedEntry,
): { character: IndexedEntry; knowledge: Knowledge }[] {
  return listKnowledge(index, entry).flatMap((knowledge) =>
    resolveId(index, { id: knowledge.id }).map((character) => ({ character, knowledge })));
}
