import type { ParsedReference } from '../core/entry-parser';
import type { RelationKind } from '../core/project-config';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findKindSettings, getKind } from '../core/relation-kinds';
import type { Timeline } from './story-position';

/** An entry that describes how one entry relates to another, seen from one of the two. */
export interface Relationship {
  entry: IndexedEntry;
  /** Entries at the other end. Empty when that field is not filled in yet. */
  others: IndexedEntry[];
  /** Whether the relation starts at the current entry. */
  isOutgoing: boolean;
  /** It holds in both directions, so neither end comes first. */
  isMutual?: true;
  /** What the author wrote as `kind`, such as trust. */
  kind?: string;
  /** What the entry at the other end is, such as master. */
  role?: string;
  /** Events with which the relation begins and ends. */
  start?: IndexedEntry;
  end?: IndexedEntry;
  /** Nothing says whether it begins before or after another relation of the same two. */
  isOrderUndecided?: true;
  /** Members of a group at the other end to whom it applies as well. */
  members?: IndexedEntry[];
  /** Relations of groups that it replaces, because it is more specific. */
  replaces?: IndexedEntry[];
}

export interface RelationEnds {
  from: IndexedEntry[];
  to: IndexedEntry[];
}

/** Where a relation stands at the story position. */
export interface RelationState {
  state: 'active' | 'ended' | 'later' | 'possible' | 'excluded' | 'undecided';
  /** It ends with the position itself, so it still holds in that scene. */
  endsHere?: true;
}

/** Reads both ends. Undefined when the type of the entry is no relation. */
export function findEnds(index: ProjectIndex, entry: IndexedEntry): RelationEnds | undefined {
  const read = (name: string) => {
    const reference = entry.references.find(({ field }) => field === name);
    return reference?.values.flatMap(({ id }) =>
      resolveId(index, { id, target: reference.target, also: reference.also }));
  };
  const [from, to] = [read('from'), read('to')];
  return from && to ? { from, to } : undefined;
}

/** What a relation says besides its ends: its kind, the two roles and whether it goes both ways. */
export interface RelationNature {
  kind?: string;
  roles: Pick<RelationKind, 'from' | 'to'>;
  isMutual: boolean;
}

export function getNature(index: ProjectIndex, entry: IndexedEntry): RelationNature {
  const kind = getKind(entry);
  const { from, to } = findKindSettings(index.config, entry) ?? {};
  // Only the entry decides. The configuration fills the field in when the author picks a kind.
  return { ...(kind ? { kind } : {}), roles: { from, to }, isMutual: entry.fields.mutual === true };
}

type Mark = 'isValidFrom' | 'isValidUntil';

export function findMarkedField(
  index: ProjectIndex, entry: IndexedEntry, mark: Mark,
): ParsedReference | undefined {
  const field = index.config.types.find(({ key }) => key === entry.type)?.references
    .find((reference) => reference[mark])?.field;
  return field === undefined
    ? undefined
    : entry.references.find((reference) => reference.field === field);
}

/** The event in a marked field, if the ID stands for a single entry. */
export function findEvent(
  index: ProjectIndex, entry: IndexedEntry, mark: Mark,
): IndexedEntry | undefined {
  const reference = findMarkedField(index, entry, mark);
  const matches = (reference?.values ?? [])
    .flatMap(({ id }) => resolveId(index, { id, target: reference!.target }));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Whether a relation has no place in the present of the story position. */
export function isOutOfForce({ state }: RelationState): boolean {
  return state !== 'active' && state !== 'undecided';
}

/**
 * Whether nothing speaks against a relation at the story position. One without events, or without
 * a position, always holds.
 */
export function holdsAt(index: ProjectIndex, entry: IndexedEntry, getTime?: Timeline): boolean {
  return !getTime || getTime(entry).time === undefined ||
    getRelationState(index, entry, getTime)?.state === 'active';
}

/** Undefined when the project does not record when relations begin or end. */
export function getRelationState(
  index: ProjectIndex, entry: IndexedEntry, getTime: Timeline,
): RelationState | undefined {
  if (!findMarkedField(index, entry, 'isValidFrom') &&
      !findMarkedField(index, entry, 'isValidUntil')) {
    return undefined;
  }
  const end = findEvent(index, entry, 'isValidUntil');
  if (end && getTime(end).time === 'present') {
    return { state: 'active', endsHere: true };
  }
  const { time, isEnded } = getTime(entry);
  if (isEnded) {
    return { state: 'ended' };
  }
  switch (time) {
    case 'past':
    case 'present':
      return { state: 'active' };
    case 'future':
      return { state: 'later' };
    case 'possible':
    case 'excluded':
      return { state: time };
    default:
      return { state: 'undecided' };
  }
}
