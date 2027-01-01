import type { ProjectConfig } from './project-config';
import type { ProjectIndex } from './project-index';
import type { QueryItem } from './query-page';
import { readDate } from './query-parser';
import type {
  Expression, Query, QueryColumn, QueryFunction, QuerySource, QueryStep,
} from './query-parser';
import {
  compareValues, createTextOrder, isRecord, isTruthy, QueryDate, QueryLink, QueryRecord,
  toQueryValue, toText,
} from './query-values';
import type { CompareText, QueryValue } from './query-values';

export interface QueryRow {
  /** Undefined for a group. */
  entry?: QueryItem;
  /** What the first column shows: the entry, or the value of the group. */
  key: QueryValue;
  /** One value for each column. */
  values: QueryValue[];
}

export interface QueryResult {
  kind: Query['kind'];
  showsEntry: boolean;
  /** Name of the value that the rows were grouped by. */
  groupTitle?: string;
  titles: string[];
  rows: QueryRow[];
}

interface Surroundings {
  compareText: CompareText;
  now: Date;
  findEntry(target: string): QueryItem | undefined;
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

/** Lists the folders that a source asks for, without those that it leaves out. */
function listFolders(source: QuerySource): string[] {
  switch (source.kind) {
    case 'folder':
      return [source.path];
    case 'not':
      return [];
    default:
      return [...listFolders(source.left), ...listFolders(source.right)];
  }
}

/** A folder that queries do not read. `excluded` is the setting that keeps it out, if any. */
export interface UnreadFolder {
  path: string;
  excluded?: string;
}

/** Explains an empty result: names a folder after `FROM`, but only when none of them is read. */
export function findUnreadFolder(
  { types, queryDirectories, exclude }: ProjectConfig,
  { source }: Query,
): UnreadFolder | undefined {
  const isWithin = (path: string, folder: string) => (path + '/').startsWith(folder + '/');
  const read = [...types.map(({ directory }) => directory), ...queryDirectories];
  const folders = (source ? listFolders(source) : []).map((path) => ({
    path,
    excluded: exclude.find((folder) => isWithin(path.toLowerCase(), folder.toLowerCase())),
    isRead: !path || read.some((folder) => isWithin(path, folder) || isWithin(folder, path)),
  }));
  if (folders.some(({ isRead, excluded }) => isRead && excluded === undefined)) {
    return undefined;
  }
  const [first] = folders;
  return first && {
    path: first.path, ...first.excluded === undefined ? {} : { excluded: first.excluded },
  };
}

/**
 * Finds entries by ID, path or file name. Anything that fits more than one entry is left out.
 * Other files are found by path or file name, unless an entry has the same.
 */
function createEntryFinder(
  { entries, entriesById, pages }: ProjectIndex,
): Surroundings['findEntry'] {
  let places: Map<string, QueryItem | undefined> | undefined;
  const simplify = (path: string) => path.replace(/\.md$/i, '');
  const listPlaces = (items: readonly QueryItem[]) => {
    const found = new Map<string, QueryItem | undefined>();
    for (const item of items) {
      const path = simplify(item.path);
      for (const place of new Set([path, path.slice(path.lastIndexOf('/') + 1)])) {
        found.set(place, found.has(place) ? undefined : item);
      }
    }
    return found;
  };
  return (target) => {
    const [entry, ...others] = entriesById.get(target) ?? [];
    if (entry) {
      return others.length ? undefined : entry;
    }
    places ??= new Map([...listPlaces(pages), ...listPlaces(entries)]);
    return places.get(simplify(target));
  };
}

function readMember(value: QueryValue, key: QueryValue): QueryValue {
  if (typeof key === 'number') {
    return Array.isArray(value) ? value.at(key) ?? null : null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => readMember(item, key));
  }
  if (value instanceof QueryRecord) {
    return typeof key === 'string' ? value.read(key) : null;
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

function toPlain(value: QueryValue): QueryValue {
  return value instanceof QueryRecord ? value.toObject() : value;
}

function contains(written: QueryValue, wanted: QueryValue, isSame: IsSame): boolean {
  const value = toPlain(written);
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

function link(target: QueryValue, label: QueryValue, { findEntry }: Surroundings): QueryValue {
  const entry = target instanceof QueryLink ? target.entry
    : typeof target === 'string' ? findEntry(target) : undefined;
  const text = label === null ? undefined : toText(label);
  // Without an entry there is no place to go to, so only the text is left.
  return entry ? new QueryLink(entry, text) : target === null ? null : text ?? toText(target);
}

function call(name: QueryFunction, items: QueryValue[], surroundings: Surroundings): QueryValue {
  const { compareText } = surroundings;
  const [first = null, second = null, third = null] = items;
  const isSame: IsSame = (a, b) => compareValues(a, b, compareText) === 0;
  const changeText = (value: QueryValue, change: (text: string) => QueryValue) =>
    forEach(value, (item) => typeof item === 'string' ? change(item) : null);
  const lower = (written: QueryValue): QueryValue => {
    const value = toPlain(written);
    return typeof value === 'string' ? value.toLowerCase()
      : Array.isArray(value) ? value.map(lower)
      : isRecord(value)
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key.toLowerCase(), item]))
        : value;
  };
  switch (name) {
    case 'contains':
      return forEach(second, (wanted) => contains(first, wanted, isSame));
    case 'icontains':
      return forEach(second, (wanted) => contains(lower(first), lower(wanted), isSame));
    case 'econtains':
      return forEach(second, (wanted) => Array.isArray(first)
        ? first.some((item) => isSame(item, wanted))
        : contains(first, wanted, isSame));
    case 'length': {
      const value = toPlain(first);
      return isRecord(value) ? Object.keys(value).length
        : typeof value === 'string' || Array.isArray(value) ? value.length : 0;
    }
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
    case 'list':
      return items;
    case 'link':
      return forEach(first, (target) => link(target, second, surroundings));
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
  row: QueryRecord,
  surroundings: Surroundings,
): QueryValue {
  const read = (part: Expression) => evaluate(part, row, surroundings);
  switch (expression.kind) {
    case 'value':
      return expression.value;
    case 'date':
      return new QueryDate(expression.text, readDate(expression.text)!);
    case 'today':
      return getToday(surroundings.now, expression.hasTime);
    case 'field':
      return row.read(expression.name);
    case 'row':
      // `row` can also be the name of an added value, as in `(row) => row.type`.
      return row.has('row') ? row.read('row') : row.toObject();
    case 'file':
      return readMember(row.read('file'), expression.part);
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
    case 'filter': {
      const items = read(expression.of);
      return Array.isArray(items)
        ? items.filter((item) => isTruthy(evaluate(
          expression.condition, row.add(expression.parameter, item), surroundings)))
        : null;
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

/** One line of the result while the steps run. */
interface Line {
  key: QueryValue;
  row: QueryRecord;
}

function sortLines(
  lines: Line[],
  keys: Extract<QueryStep, { kind: 'sort' }>['keys'],
  surroundings: Surroundings,
): Line[] {
  const sorted = lines.map((line) =>
    ({ line, values: keys.map(({ value }) => evaluate(value, line.row, surroundings)) }));
  sorted.sort((a, b) => {
    for (const [at, { isDescending }] of keys.entries()) {
      const order = compareValues(a.values[at]!, b.values[at]!, surroundings.compareText);
      if (order) {
        return isDescending ? -order : order;
      }
    }
    return 0;
  });
  return sorted.map(({ line }) => line);
}

/** Groups are sorted by their value. The rows within a group keep their order. */
function groupLines(
  lines: Line[],
  { title, value }: QueryColumn,
  surroundings: Surroundings,
): Line[] {
  const { compareText } = surroundings;
  const sorted = lines.map(({ row }) => ({ row, key: evaluate(value, row, surroundings) }))
    .sort((a, b) => compareValues(a.key, b.key, compareText));
  const groups: { key: QueryValue; rows: QueryRecord[] }[] = [];
  for (const { row, key } of sorted) {
    const last = groups.at(-1);
    if (last && compareValues(last.key, key, compareText) === 0) {
      last.rows.push(row);
    } else {
      groups.push({ key, rows: [row] });
    }
  }
  return groups.map(({ key, rows }) => ({
    key,
    row: new QueryRecord(undefined,
      new Map<string, QueryValue>([['key', key], ['rows', rows], [title, key]])),
  }));
}

/** A list becomes one line for each item, so an empty one leaves no line. */
function flattenLines(
  lines: Line[],
  { title, value }: QueryColumn,
  surroundings: Surroundings,
): Line[] {
  return lines.flatMap(({ key, row }) => {
    const items = evaluate(value, row, surroundings);
    return (Array.isArray(items) ? items : [items])
      .map((item) => ({ key, row: row.add(title, item) }));
  });
}

/**
 * Lists the entries and query pages of one project. Without `SORT` they keep the order of their
 * paths.
 */
export function runQuery(index: ProjectIndex, query: Query, now = new Date()): QueryResult {
  const surroundings: Surroundings = {
    compareText: createTextOrder(index.config.language), now, findEntry: createEntryFinder(index),
  };
  const { source } = query;
  const items: QueryItem[] = [...index.entries, ...index.pages];
  if (index.pages.length) {
    items.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }
  let lines = items.filter(({ path }) => !source || isFrom(source, path))
    .map((entry): Line => ({ key: new QueryLink(entry), row: new QueryRecord(entry) }));
  let groupTitle: string | undefined;
  for (const step of query.steps) {
    switch (step.kind) {
      case 'where':
        lines = lines.filter(({ row }) => isTruthy(evaluate(step.condition, row, surroundings)));
        break;
      case 'limit':
        lines = lines.slice(0, step.count);
        break;
      case 'sort':
        lines = sortLines(lines, step.keys, surroundings);
        break;
      case 'group':
        lines = groupLines(lines, step.by, surroundings);
        groupTitle = step.by.title;
        break;
      case 'flatten':
        lines = flattenLines(lines, step.by, surroundings);
    }
  }
  return {
    kind: query.kind,
    showsEntry: query.showsEntry,
    ...groupTitle === undefined ? {} : { groupTitle },
    titles: query.columns.map(({ title }) => title),
    rows: lines.map(({ key, row }) => ({
      ...row.entry && { entry: row.entry },
      key,
      values: query.columns.map(({ value }) => evaluate(value, row, surroundings)),
    })),
  };
}
