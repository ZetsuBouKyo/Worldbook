import type { ParsedEntry, ReferenceValue } from './entry-parser';
import type { RecordedNumber } from './number-fields';
import type { ProjectConfig } from './project-config';
import type { FieldReader } from './story-fields';

/** An ID in a field with a fixed meaning. It is no relation, but it still needs an entry. */
export interface PlacedId extends ReferenceValue {
  field: string;
  /** Empty when the project has no such type. */
  target: string;
}

/** Lists the events and characters that knowledge and numbers refer to, except for `who`. */
export function listRecordIds(
  { knownBy = [], attitudes = [], sharedNumbers }:
    Pick<ParsedEntry, 'knownBy' | 'attitudes' | 'sharedNumbers'>,
  config: ProjectConfig,
): PlacedId[] {
  const event = getKnowledgeTarget(config, 'since');
  const listEvents = (numbers: readonly RecordedNumber[], prefix = '') =>
    numbers.flatMap(({ key, records }) => records.flatMap(({ since }) =>
      since ? [{ ...since, field: prefix + key + '.since', target: event }] : []));
  return [
    ...knownBy.flatMap(({ since }) =>
      since ? [{ ...since, field: 'known_by.since', target: event }] : []),
    ...attitudes.flatMap(({ to, numbers }) => [
      { ...to, field: 'attitudes.to', target: getKnowledgeTarget(config, 'who') },
      ...listEvents(numbers, 'attitudes.'),
    ]),
    ...listEvents(sharedNumbers),
  ];
}

/** What a character makes of an entry. The words are values of `as`. */
export const KNOWLEDGE_STATES = ['knows', 'suspects', 'mistaken', 'can_infer'] as const;
export type KnowledgeState = (typeof KNOWLEDGE_STATES)[number];

const FULL_STRENGTH = 100;

/** One item of `known_by`. The ID and the position are those of the character. */
export interface KnowledgeRecord extends ReferenceValue {
  as: KnowledgeState;
  /** 0 to 100. What it stands for depends on the state. */
  strength: number;
  /** Event from which the record applies. */
  since?: ReferenceValue;
  /** What the character believes, or the clues they hold. Never the truth of the entry. */
  belief?: string;
  /** A value cannot be used, so the character must not count as knowing the entry. */
  isInvalid?: true;
}

/** The type that a key inside `known_by` refers to. Empty when the project has no such type. */
export function getKnowledgeTarget(config: ProjectConfig, key: 'who' | 'since'): string {
  const type = key === 'who' ? 'character' : 'event';
  return config.types.some((item) => item.key === type) ? type : '';
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

function readRecord(reader: FieldReader, item: unknown, position: number): KnowledgeRecord[] {
  const path = ['known_by', position];
  if (typeof item === 'string' && item.trim()) {
    return [{ id: item.trim(), ...reader.locate(path), as: 'knows', strength: FULL_STRENGTH }];
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    reader.report('field-invalid', 'known_by', path);
    return [];
  }
  const data = item as Record<string, unknown>;
  let isInvalid = false;
  const reject = (key: string) => {
    isInvalid = true;
    reader.report('field-invalid', 'known_by.' + key, [...path, key]);
  };
  const text = (key: string): string | undefined => {
    const value = data[key];
    if (isBlank(value)) {
      return undefined;
    }
    if (typeof value !== 'string') {
      reject(key);
      return undefined;
    }
    return value.trim();
  };
  const who = text('who');
  if (who === undefined) {
    if (!isInvalid) {
      reader.report('field-missing', 'known_by.who', path);
    }
    return [];
  }
  const state = text('as') ?? 'knows';
  const as = KNOWLEDGE_STATES.find((known) => known === state);
  if (!as) {
    reject('as');
  }
  const strength = data.strength ?? FULL_STRENGTH;
  const isInRange = Number.isInteger(strength) && Number(strength) >= 0 &&
    Number(strength) <= FULL_STRENGTH;
  if (!isInRange) {
    reject('strength');
  }
  const since = text('since');
  const belief = text('belief');
  if (as && as !== 'knows' && belief === undefined && isBlank(data.belief)) {
    reader.report('field-missing', 'known_by.belief', path);
  }
  return [{
    id: who, ...reader.locate([...path, 'who']),
    as: as ?? 'knows', strength: isInRange ? Number(strength) : 0,
    ...(since ? { since: { id: since, ...reader.locate([...path, 'since']) } } : {}),
    ...(belief ? { belief } : {}),
    // Kept, because dropping it could let a rule for participants say that they know.
    ...(isInvalid ? { isInvalid } : {}),
  }];
}

/** Reads `known_by`. Undefined means that nobody recorded it. */
export function readKnowledge(reader: FieldReader): KnowledgeRecord[] | undefined {
  const { known_by: value } = reader.fields;
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    reader.report('field-invalid', 'known_by');
    return [];
  }
  return value.flatMap((item: unknown, position) => readRecord(reader, item, position));
}
