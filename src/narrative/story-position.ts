import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { isReadType } from '../core/story-fields';
import { compareStoryOrder, hasStoryOrder } from './story-order';

/** Where the author writes: before, during or after an event or chapter. */
export const POSITION_SIDES = ['before', 'at', 'after'] as const;
export type PositionSide = (typeof POSITION_SIDES)[number];

/**
 * When something happens, seen from the story position. Where the story divides, it only may
 * happen later (`possible`), or belongs to a line that was not taken (`excluded`).
 */
export type StoryTime = 'past' | 'present' | 'future' | 'possible' | 'excluded' | 'undecided';

/** Whether it has not happened yet, for certain or not. */
export function isAhead(time: StoryTime | undefined): boolean {
  return time === 'future' || time === 'possible';
}

/** Whether something that began then counts at the story position. */
export function isReached(time: StoryTime | undefined): boolean {
  return !isAhead(time) && time !== 'excluded';
}

export interface EntryTime {
  /** Missing when nothing says when the entry applies, such as for a character. */
  time?: StoryTime;
  /** The entry stopped being true before the story position. */
  isEnded?: true;
}

export type Timeline = (entry: IndexedEntry) => EntryTime;

type Relation = 'earlier' | 'same' | 'later' | 'possible' | 'excluded' | 'undecided';

/** Types that can be a story position. Empty when the project records no story order. */
export function listPositionTypes({ config }: ProjectIndex): string[] {
  return config.types.some(({ references }) => references.some(({ isStoryOrder }) => isStoryOrder))
    ? config.types.filter(({ key, references }) =>
        references.some(({ isStoryOrder }) => isStoryOrder) || isReadType(config, key))
      .map(({ key }) => key)
    : [];
}

function unique<T>(values: readonly T[]): T | undefined {
  return values.length && values.every((value) => value === values[0]) ? values[0] : undefined;
}

/** Events that happen in the scenes of a chapter. Events that are only mentioned do not count. */
function listEvents(index: ProjectIndex, { story }: IndexedEntry): IndexedEntry[] {
  return [...new Set((story?.scenes ?? []).flatMap(({ events }) =>
    events.flatMap(({ id }) => resolveId(index, { id }))))]
    .filter(({ type }) => hasStoryOrder(index, type));
}

/**
 * Sorts entries by when they happen, seen from a story position. It only selects background and
 * reports no contradictions, so here chapters may be compared by their events.
 */
export function createTimeline(
  index: ProjectIndex, position: IndexedEntry, side: PositionSide = 'at',
): Timeline | undefined {
  if (!listPositionTypes(index).includes(position.type ?? '')) {
    return undefined;
  }
  const createComparison = (point: IndexedEntry) => {
    const { earlier, later, possible, excluded } = compareStoryOrder(index, point);
    const known = new Map<IndexedEntry, Relation>([
      ...earlier.map((entry) => [entry, 'earlier'] as const),
      ...later.map((entry) => [entry, 'later'] as const),
      ...possible.map((entry) => [entry, 'possible'] as const),
      ...excluded.map((entry) => [entry, 'excluded'] as const), [point, 'same'],
    ]);
    return (entry: IndexedEntry): Relation => known.get(entry) ?? 'undecided';
  };
  const compare = createComparison(position);
  const compareEvents = listEvents(index, position).map(createComparison);

  const getTime = (relation: Relation): StoryTime => {
    switch (relation) {
      case 'earlier':
        return 'past';
      case 'later':
        return 'future';
      case 'same':
        return side === 'before' ? 'future' : side === 'after' ? 'past' : 'present';
      default:
        return relation;
    }
  };
  /** Between two events of the chapter nothing is certain, because one may be a flashback. */
  const relateEvent = (event: IndexedEntry): Relation => {
    const own = compare(event);
    if (own !== 'undecided') {
      return own;
    }
    const relations = compareEvents.map((relate) => relate(event));
    // One event of the chapter settles the line, although the others leave it open.
    const settled = relations.filter((relation) => relation !== 'possible');
    return relations.includes('same') ? 'same'
      : relations.includes('excluded') ? 'excluded'
      : unique(settled.length ? settled : relations) ?? 'undecided';
  };
  const getOwnTime = (entry: IndexedEntry): StoryTime | undefined => {
    const relation = relateEvent(entry);
    if (relation !== 'undecided') {
      return getTime(relation);
    }
    const times = new Set(listEvents(index, entry).map((event) => getTime(relateEvent(event))));
    if (!times.size) {
      return hasStoryOrder(index, entry.type) ? 'undecided' : undefined;
    }
    // A chapter cannot happen without one of its events.
    if (times.size === 1 || times.has('excluded')) {
      return times.has('excluded') ? 'excluded' : [...times][0];
    }
    if ([...times].every(isAhead)) {
      return 'possible';
    }
    // A chapter that also shows something later or unknown must not count as known.
    return [...times].some((time) => isAhead(time) || time === 'undecided') ? 'undecided' : 'present';
  };

  const known = new Map<IndexedEntry, EntryTime>();
  const fields = new Map(index.config.types.map(({ key, references }) => [key, {
    from: references.find(({ isValidFrom }) => isValidFrom)?.field,
    until: references.find(({ isValidUntil }) => isValidUntil)?.field,
  }]));
  /** Undefined when the field is empty. An ID without a single entry decides nothing. */
  const getFieldTime = (entry: IndexedEntry, field?: string): StoryTime | undefined => {
    const reference = entry.references.find((item) => item.field === field);
    const [value] = reference?.values ?? [];
    if (field === undefined || !value) {
      return undefined;
    }
    const matches = resolveId(index, { id: value.id, target: reference!.target });
    return matches.length === 1 ? getOwnTime(matches[0]!) ?? 'undecided' : 'undecided';
  };
  const calculate = (entry: IndexedEntry): EntryTime => {
    const own = getOwnTime(entry);
    if (own) {
      return { time: own };
    }
    const { from, until } = fields.get(entry.type ?? '') ?? {};
    const start = getFieldTime(entry, from);
    const written = getFieldTime(entry, until);
    // An end in a line that was not taken never comes.
    const end = written === 'excluded' ? undefined : written;
    if (start === 'excluded') {
      return { time: 'excluded' };
    }
    if (end === 'past') {
      return { time: 'past', isEnded: true };
    }
    if (start === undefined) {
      return end ? { time: 'undecided' } : {};
    }
    // Something that began may have ended already, unless its end is known to be later.
    return { time: !isAhead(start) && end === 'undecided' ? 'undecided' : start };
  };
  return (entry) => {
    const result = known.get(entry) ?? calculate(entry);
    known.set(entry, result);
    return result;
  };
}
