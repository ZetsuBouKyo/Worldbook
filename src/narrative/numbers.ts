import type { RecordedNumber } from '../core/number-fields';
import type { NumberField } from '../core/project-config';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findLatest, getStart, getStartTime } from './knowledge';
import { findEnds } from './relation-state';
import { isReached } from './story-position';
import type { Timeline } from './story-position';

/** A number at the story position. */
export interface CurrentNumber {
  field: NumberField;
  /** Undefined when nothing says which of the recorded numbers counts. */
  value?: number;
  /** The event from which the value applies. */
  since?: IndexedEntry;
  /** It is recorded in several places, which contradict each other. */
  isRepeated?: true;
}

/** A number between the current character and another one. */
export interface CharacterNumber extends CurrentNumber {
  other: IndexedEntry;
  direction: 'from' | 'to' | 'both';
  /** The entry in which it is written. */
  source: IndexedEntry;
}

/** Undefined when nothing is recorded up to the position. That never means zero. */
function getCurrent(
  index: ProjectIndex, field: NumberField, { records, isInvalid }: RecordedNumber,
  getTime?: Timeline,
): CurrentNumber | undefined {
  if (isInvalid) {
    return { field };
  }
  let reached = records;
  let latest = records.at(-1);
  if (getTime) {
    const times = records.map((record) => getStartTime(index, record, getTime));
    if (times.includes('undecided')) {
      return { field };
    }
    reached = records.filter((_, position) => isReached(times[position]));
    latest = findLatest(index, reached);
  }
  if (!reached.length) {
    return undefined;
  }
  const since = latest && getStart(index, latest);
  return { field, ...(latest ? { value: latest.value } : {}), ...(since ? { since } : {}) };
}

function getFields(
  { config }: ProjectIndex, { type }: IndexedEntry, key: 'attitudes' | 'sharedValues',
): NumberField[] {
  return config.types.find((item) => item.key === type)?.[key] ?? [];
}

/** What a character makes of others, once for each of them. */
export function getAttitudes(
  index: ProjectIndex, character: IndexedEntry, getTime?: Timeline,
): { to: IndexedEntry; numbers: CurrentNumber[] }[] {
  const fields = getFields(index, character, 'attitudes');
  const targets = new Map<IndexedEntry, RecordedNumber[]>();
  for (const { to, numbers } of character.attitudes ?? []) {
    const matches = resolveId(index, { id: to.id, target: 'character' });
    if (matches.length === 1) {
      targets.set(matches[0]!, [...(targets.get(matches[0]!) ?? []), ...numbers]);
    }
  }
  return [...targets].map(([to, numbers]) => ({
    to, numbers: fields.flatMap((field): CurrentNumber[] => {
      const recorded = numbers.filter(({ key }) => key === field.key);
      if (recorded.length > 1) {
        return [{ field, isRepeated: true }];
      }
      return recorded.flatMap((number) => getCurrent(index, field, number, getTime) ?? []);
    }),
  })).filter(({ numbers }) => numbers.length);
}

export interface SharedNumber {
  entry: IndexedEntry;
  ends: readonly [IndexedEntry, IndexedEntry];
  number: RecordedNumber;
  /** Other relations of the same two that record the same number. */
  repeated: IndexedEntry[];
  /** It only tells how the first end stands to the second. */
  isOneWay?: true;
}

const cache = new WeakMap<ProjectIndex, readonly SharedNumber[]>();

/** Lists every shared number of the project, and which of them contradict each other. */
export function listSharedNumbers(index: ProjectIndex): readonly SharedNumber[] {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const groups = new Map<string, SharedNumber[]>();
  const result: { item: SharedNumber; keys: string[] }[] = [];
  for (const entry of index.entries) {
    const ends = entry.sharedNumbers.length && entry.status !== 'deprecated'
      ? findEnds(index, entry) : undefined;
    if (!ends || ends.from.length !== 1 || ends.to.length !== 1) {
      continue;
    }
    const pair = [ends.from[0]!, ends.to[0]!] as const;
    const paths = pair.map(({ path }) => path);
    const isMutual = entry.fields.mutual === true;
    const fields = getFields(index, entry, 'sharedValues');
    for (const number of entry.sharedNumbers) {
      const isSplit = fields.find(({ key }) => key === number.key)?.isByDirection;
      // Which end comes first makes no difference for something that both share.
      const directions = isSplit
        ? [['from', ...paths], ...(isMutual ? [['from', ...[...paths].reverse()]] : [])]
        : [[...paths].sort()];
      const item: SharedNumber = {
        entry, ends: pair, number, repeated: [], ...(isSplit && !isMutual ? { isOneWay: true } : {}),
      };
      const keys = directions.map((direction) => JSON.stringify([number.key, ...direction]));
      keys.forEach((key) => groups.set(key, [...(groups.get(key) ?? []), item]));
      result.push({ item, keys });
    }
  }
  for (const { item, keys } of result) {
    item.repeated = [...new Set(keys.flatMap((key) => groups.get(key)!))]
      .filter((other) => other !== item).map(({ entry }) => entry);
  }
  const numbers = result.map(({ item }) => item);
  cache.set(index, numbers);
  return numbers;
}

function getCurrentShared(
  index: ProjectIndex, { entry, number, repeated }: SharedNumber, getTime?: Timeline,
): CurrentNumber | undefined {
  // A relation that has not begun has no number yet.
  if (!isReached(getTime?.(entry).time)) {
    return undefined;
  }
  const field = getFields(index, entry, 'sharedValues').find(({ key }) => key === number.key)!;
  return repeated.length ? { field, isRepeated: true } : getCurrent(index, field, number, getTime);
}

/** The shared numbers that one relation holds. */
export function getSharedNumbers(
  index: ProjectIndex, relation: IndexedEntry, getTime?: Timeline,
): CurrentNumber[] {
  return relation.sharedNumbers.length
    ? listSharedNumbers(index).filter(({ entry }) => entry === relation)
      .flatMap((item) => getCurrentShared(index, item, getTime) ?? [])
    : [];
}

/** Every number between a character and others, those with the same character together. */
export function listCharacterNumbers(
  index: ProjectIndex, character: IndexedEntry, getTime?: Timeline,
): CharacterNumber[] {
  const own = getAttitudes(index, character, getTime).flatMap(({ to, numbers }) =>
    numbers.map((number): CharacterNumber =>
      ({ ...number, other: to, direction: 'from', source: character })));
  const incoming = index.entries.filter((entry) => entry !== character && entry.attitudes?.length)
    .flatMap((source) => getAttitudes(index, source, getTime)
      .filter(({ to }) => to === character).flatMap(({ numbers }) =>
        numbers.map((number): CharacterNumber =>
          ({ ...number, other: source, direction: 'to', source }))));
  const shared = listSharedNumbers(index).filter(({ ends }) => ends.includes(character))
    .flatMap((item) => {
      const number = getCurrentShared(index, item, getTime);
      const isFirst = item.ends[0] === character;
      const other = isFirst ? item.ends[1] : item.ends[0];
      const direction = !item.isOneWay ? 'both' as const : isFirst ? 'from' as const : 'to' as const;
      return number ? [{ ...number, other, direction, source: item.entry }] : [];
    });
  const all = [...own, ...incoming, ...shared];
  const order = [...new Set(all.map(({ other }) => other))];
  return all.sort((a, b) => order.indexOf(a.other) - order.indexOf(b.other));
}
