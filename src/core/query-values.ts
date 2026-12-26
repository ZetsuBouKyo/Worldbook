import type { IndexedEntry } from './project-index';
import { readDate } from './query-parser';

export class QueryDate {
  /** `text` is what the author wrote. */
  constructor(readonly text: string, readonly time: number) {}
}

/** Stands for the entry itself, so that the page can link to it. */
export class QueryLink {
  constructor(readonly entry: IndexedEntry) {}
}

export type QueryValue =
  | null | boolean | number | string | QueryDate | QueryLink
  | QueryValue[] | { [key: string]: QueryValue };

/** Turns a value of the front matter into one that queries can compare. */
export function toQueryValue(value: unknown): QueryValue {
  if (typeof value === 'string') {
    const time = readDate(value);
    return time === undefined ? value : new QueryDate(value, time);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (value instanceof Date) {
    return new QueryDate(value.toISOString().slice(0, 10), value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map(toQueryValue);
  }
  return value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toQueryValue(item)]))
    : null;
}

export function isRecord(value: QueryValue): value is { [key: string]: QueryValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    !(value instanceof QueryDate) && !(value instanceof QueryLink);
}

export function isTruthy(value: QueryValue): boolean {
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return isRecord(value) ? Object.keys(value).length > 0 : Boolean(value);
}

export function toText(value: QueryValue): string {
  if (value instanceof QueryDate) {
    return value.text;
  }
  if (value instanceof QueryLink) {
    return value.entry.name;
  }
  if (Array.isArray(value)) {
    return value.map(toText).join(', ');
  }
  return isRecord(value)
    ? Object.entries(value).map(([key, item]) => key + ': ' + toText(item)).join(', ')
    : value === null ? '' : String(value);
}

function getKind(value: Exclude<QueryValue, null>): string {
  return Array.isArray(value) ? 'array'
    : value instanceof QueryDate ? 'date'
    : value instanceof QueryLink ? 'link'
    : typeof value;
}

export type CompareText = (a: string, b: string) => number;

/** Sorts words the way the project's language does. Only identical texts are equal. */
export function createTextOrder(language: string): CompareText {
  let collator: Intl.Collator;
  try {
    collator = new Intl.Collator(language.replaceAll('_', '-'));
  } catch {
    collator = new Intl.Collator('en');
  }
  return (a, b) => a === b ? 0 : collator.compare(a, b) || (a < b ? -1 : 1);
}

/** A missing value comes first, and values of different kinds are never equal. */
export function compareValues(a: QueryValue, b: QueryValue, compareText: CompareText): number {
  if (a === null || b === null) {
    return Number(a !== null) - Number(b !== null);
  }
  const [kind, other] = [getKind(a), getKind(b)];
  if (kind !== other) {
    return kind < other ? -1 : 1;
  }
  if (typeof a === 'string') {
    return compareText(a, b as string);
  }
  if (typeof a === 'number' || typeof a === 'boolean') {
    return Number(a) - Number(b);
  }
  if (a instanceof QueryDate) {
    return a.time - (b as QueryDate).time;
  }
  if (a instanceof QueryLink) {
    return compareText(a.entry.path, (b as QueryLink).entry.path);
  }
  if (Array.isArray(a)) {
    const items = b as QueryValue[];
    for (let at = 0; at < Math.min(a.length, items.length); at++) {
      const order = compareValues(a[at]!, items[at]!, compareText);
      if (order) {
        return order;
      }
    }
    return a.length - items.length;
  }
  const record = b as { [key: string]: QueryValue };
  const [keys, others] = [Object.keys(a).sort(), Object.keys(record).sort()];
  return compareValues(keys, others, compareText) ||
    compareValues(keys.map((key) => a[key]!), keys.map((key) => record[key]!), compareText);
}
