import type { IndexedEntry, ProjectIndex } from './project-index';
import { readDate } from './query-parser';
import type { Expression, Query, QueryFunction, QuerySource } from './query-parser';
import {
  compareValues, createTextOrder, isRecord, isTruthy, QueryDate, QueryLink, toQueryValue, toText,
} from './query-values';
import type { CompareText, QueryValue } from './query-values';

export interface QueryRow {
  entry: IndexedEntry;
  /** One value for each column. */
  values: QueryValue[];
}

export interface QueryResult {
  kind: Query['kind'];
  showsEntry: boolean;
  titles: string[];
  rows: QueryRow[];
}

interface Surroundings {
  compareText: CompareText;
  now: Date;
}

function isFrom(source: QuerySource, path: string): boolean {
  switch (source.kind) {
    case 'folder':
      return !source.path || path.startsWith(source.path + '/') ||
        path === source.path || path === source.path + '.md';
    case 'not':
      return !isFrom(source.of, path);
    case 'and':
      return isFrom(source.left, path) && isFrom(source.right, path);
    case 'or':
      return isFrom(source.left, path) || isFrom(source.right, path);
  }
}

/** Fields can also be written in lower case and with `-` for spaces, as in Dataview. */
function readField(fields: Readonly<Record<string, unknown>>, name: string): QueryValue {
  const simplify = (key: string) => key.trim().toLowerCase().replace(/\s+/g, '-');
  const key = Object.hasOwn(fields, name)
    ? name
    : Object.keys(fields).find((item) => simplify(item) === name);
  return key === undefined ? null : toQueryValue(fields[key]);
}

function readMember(value: QueryValue, key: QueryValue): QueryValue {
  if (typeof key === 'number') {
    return Array.isArray(value) ? value.at(key) ?? null : null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => readMember(item, key));
  }
  return typeof key === 'string' && isRecord(value) && Object.hasOwn(value, key)
    ? value[key]!
    : null;
}

/** Applies a function to each item when a list is given instead of a single value. */
function forEach(value: QueryValue, change: (item: QueryValue) => QueryValue): QueryValue {
  return Array.isArray(value) ? value.map((item) => forEach(item, change)) : change(value);
}

type IsSame = (a: QueryValue, b: QueryValue) => boolean;

function contains(value: QueryValue, wanted: QueryValue, isSame: IsSame): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => contains(item, wanted, isSame));
  }
  if (typeof value === 'string' && typeof wanted === 'string') {
    return value.includes(wanted);
  }
  return isRecord(value)
    ? typeof wanted === 'string' && Object.hasOwn(value, wanted)
    : value !== null && isSame(value, wanted);
}

function call(name: QueryFunction, items: QueryValue[], { compareText }: Surroundings): QueryValue {
  const [first = null, second = null, third = null] = items;
  const isSame: IsSame = (a, b) => compareValues(a, b, compareText) === 0;
  const changeText = (value: QueryValue, change: (text: string) => QueryValue) =>
    forEach(value, (item) => typeof item === 'string' ? change(item) : null);
  const lower = (value: QueryValue): QueryValue => typeof value === 'string'
    ? value.toLowerCase()
    : Array.isArray(value) ? value.map(lower)
    : isRecord(value)
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key.toLowerCase(), item]))
      : value;
  switch (name) {
    case 'contains':
      return forEach(second, (wanted) => contains(first, wanted, isSame));
    case 'icontains':
      return forEach(second, (wanted) => contains(lower(first), lower(wanted), isSame));
    case 'econtains':
      return forEach(second, (wanted) => Array.isArray(first)
        ? first.some((item) => isSame(item, wanted))
        : contains(first, wanted, isSame));
    case 'length':
      return isRecord(first) ? Object.keys(first).length
        : typeof first === 'string' || Array.isArray(first) ? first.length : 0;
    case 'lower':
      return changeText(first, (text) => text.toLowerCase());
    case 'upper':
      return changeText(first, (text) => text.toUpperCase());
    case 'startswith':
      return changeText(first, (text) => typeof second === 'string' && text.startsWith(second));
    case 'endswith':
      return changeText(first, (text) => typeof second === 'string' && text.endsWith(second));
    case 'join':
      return Array.isArray(first)
        ? first.map(toText).join(items.length > 1 ? toText(second) : ', ')
        : toText(first);
    case 'default':
      return forEach(first, (value) => value ?? second);
    case 'choice':
      return isTruthy(first) ? second : third;
    case 'date':
      return forEach(first, (value) => value instanceof QueryDate ? value : null);
  }
}

function getToday(now: Date, hasTime: boolean): QueryDate {
  // The author's clock counts. Dates in entries have no time zone either.
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString();
  const text = local.slice(0, hasTime ? 19 : 10);
  return new QueryDate(text, readDate(text)!);
}

function evaluate(
  expression: Expression,
  entry: IndexedEntry,
  surroundings: Surroundings,
): QueryValue {
  const read = (part: Expression) => evaluate(part, entry, surroundings);
  switch (expression.kind) {
    case 'value':
      return expression.value;
    case 'date':
      return new QueryDate(expression.text, readDate(expression.text)!);
    case 'today':
      return getToday(surroundings.now, expression.hasTime);
    case 'field':
      return readField(entry.fields, expression.name);
    case 'row':
      return toQueryValue(entry.fields);
    case 'file':
      return expression.part === 'link' ? new QueryLink(entry)
        : expression.part === 'path' ? entry.path
        : entry.path.slice(entry.path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    case 'list':
      return expression.items.map(read);
    case 'member':
      return readMember(read(expression.of), read(expression.key));
    case 'not':
      return !isTruthy(read(expression.of));
    case 'call': {
      // A text like date("2026-01-05") was not turned into a date yet, unlike those of fields.
      const items = expression.items.map(read);
      return call(expression.name,
        expression.name === 'date' ? items.map(toQueryDateText) : items, surroundings);
    }
    case 'operation': {
      const { operator } = expression;
      const left = read(expression.left);
      if (operator === 'and' || operator === 'or') {
        return isTruthy(left) === (operator === 'or') ? operator === 'or'
          : isTruthy(read(expression.right));
      }
      const order = compareValues(left, read(expression.right), surroundings.compareText);
      return operator === '=' ? order === 0
        : operator === '!=' ? order !== 0
        : operator === '<' ? order < 0
        : operator === '<=' ? order <= 0
        : operator === '>' ? order > 0
        : order >= 0;
    }
  }
}

function toQueryDateText(value: QueryValue): QueryValue {
  return typeof value === 'string' ? toQueryValue(value) : value;
}

/** Lists the entries of one project. Without `SORT` they keep the order of their paths. */
export function runQuery(index: ProjectIndex, query: Query, now = new Date()): QueryResult {
  const surroundings = { compareText: createTextOrder(index.config.language), now };
  const { source } = query;
  let entries = index.entries.filter(({ path }) => !source || isFrom(source, path));
  for (const step of query.steps) {
    if (step.kind === 'where') {
      entries = entries.filter((entry) =>
        isTruthy(evaluate(step.condition, entry, surroundings)));
    } else if (step.kind === 'limit') {
      entries = entries.slice(0, step.count);
    } else {
      const sorted = entries.map((entry) =>
        ({ entry, keys: step.keys.map(({ value }) => evaluate(value, entry, surroundings)) }));
      sorted.sort((a, b) => {
        for (const [at, { isDescending }] of step.keys.entries()) {
          const order = compareValues(a.keys[at]!, b.keys[at]!, surroundings.compareText);
          if (order) {
            return isDescending ? -order : order;
          }
        }
        return 0;
      });
      entries = sorted.map(({ entry }) => entry);
    }
  }
  return {
    kind: query.kind,
    showsEntry: query.showsEntry,
    titles: query.columns.map(({ title }) => title),
    rows: entries.map((entry) => ({
      entry, values: query.columns.map(({ value }) => evaluate(value, entry, surroundings)),
    })),
  };
}
