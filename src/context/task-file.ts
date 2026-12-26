import { isDeepStrictEqual } from 'node:util';
import { Document, isMap, LineCounter, parseDocument } from 'yaml';
import { createTask, SECTIONS } from './task';
import type { ContextSettings, ContextTask, CreativeLimits, Section } from './task';
import { POSITION_SIDES } from '../narrative/story-position';

/** The file a task is for. Entries keep their ID when they move, so only others need a path. */
export type TaskOwner = { entry: string } | { path: string };

/** One writing task as it is kept in the project. */
export interface TaskFile {
  name: string;
  owner: TaskOwner;
  task: ContextTask;
}

export class TaskFileError extends Error {
  constructor(
    /** The field that cannot be used. Missing when the YAML itself is damaged. */
    readonly field?: string,
    /** Starts at 1. */
    readonly line = 1,
  ) {
    super(field ?? 'yaml');
  }
}

/** Whether a path stays inside the project. Task files can come from other people. */
function isInside(path: string): boolean {
  return !/[\\:]/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function readFields(doc: Document.Parsed): Record<string, unknown> {
  if (doc.errors.length || !isMap(doc.contents)) {
    throw new TaskFileError(undefined, doc.errors[0]?.linePos?.[0].line);
  }
  try {
    return doc.toJS() as Record<string, unknown>;
  } catch {
    // Aliases that cannot be resolved, or that would grow without end.
    throw new TaskFileError();
  }
}

/** Reads a task file. Fields that this version does not know are left alone. */
export function parseTaskFile(source: string): TaskFile {
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines });
  const data = readFields(doc);
  const fail = (field: string): never => {
    const key = isMap(doc.contents)
      ? doc.contents.items.find(({ key }) => String(key) === field.split('.')[0])?.key
      : undefined;
    const range = (key as { range?: [number, number, number] } | undefined)?.range;
    throw new TaskFileError(field, range ? lines.linePos(range[0]).line : 1);
  };
  const isGiven = (value: unknown) => value !== undefined && value !== null;
  const text = (value: unknown, field: string): string | undefined => {
    if (!isGiven(value)) {
      return undefined;
    }
    return typeof value === 'string' ? value : fail(field);
  };
  const id = (field: string) => {
    const value = text(data[field], field);
    return value === undefined || value.trim() ? value : fail(field);
  };
  const number = (value: unknown, field: string, least: 0 | 1): number | undefined => {
    if (!isGiven(value)) {
      return undefined;
    }
    return Number.isSafeInteger(value) && Number(value) >= least ? Number(value) : fail(field);
  };
  const list = (field: string): string[] => {
    const value = data[field];
    if (!isGiven(value)) {
      return [];
    }
    return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim())
      ? [...new Set(value as string[])]
      : fail(field);
  };
  const group = (field: string): Record<string, unknown> | undefined => {
    const value = data[field];
    if (!isGiven(value)) {
      return undefined;
    }
    return typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : fail(field);
  };

  const name = id('name') ?? fail('name');
  const [entry, path] = [id('entry'), id('path')];
  if ((entry === undefined) === (path === undefined) || path !== undefined && !isInside(path)) {
    fail(path === undefined ? 'entry' : 'path');
  }
  const task = createTask(id('mode') ?? fail('mode'));

  const matchText = data.match_text;
  if (isGiven(matchText) && typeof matchText !== 'boolean') {
    fail('match_text');
  }
  const overrides: Partial<ContextSettings> = {
    depth: number(data.depth, 'depth', 0),
    matchText: isGiven(matchText) ? matchText as boolean : undefined,
    candidateLimit: number(data.max_entries, 'max_entries', 1),
    backgroundLimit: number(data.max_tokens, 'max_tokens', 1),
  };
  task.overrides = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined));
  task.instruction = text(data.instruction, 'instruction') ?? '';

  const limits = group('limits');
  if (limits) {
    const read = (key: keyof CreativeLimits) => text(limits[key], 'limits.' + key) ?? '';
    const result = { free: read('free'), propose: read('propose'), keep: read('keep') };
    if (Object.values(result).some(Boolean)) {
      task.limits = result;
    }
  }
  const position = id('position');
  if (position !== undefined) {
    task.position = position;
  }
  const side = text(data.position_side, 'position_side');
  if (side !== undefined) {
    task.positionSide = POSITION_SIDES.find((value) => value === side) ?? fail('position_side');
  }
  const viewpoint = id('viewpoint');
  if (viewpoint !== undefined) {
    task.viewpoint = viewpoint;
  }
  task.pinned = list('pinned');
  task.required = list('required');
  task.excluded = list('excluded');
  task.summarized = list('summarized');

  const order = list('section_order').map((section) =>
    SECTIONS.find((value) => value === section) ?? fail('section_order')) as Section[];
  task.sectionOrder = [...order, ...SECTIONS.filter((section) => !order.includes(section))];
  const capacity = group('model_capacity');
  if (capacity) {
    task.capacity = {
      total: number(capacity.total, 'model_capacity.total', 1) ?? fail('model_capacity.total'),
      reserved: number(capacity.reserved, 'model_capacity.reserved', 0) ?? 0,
    };
  }
  task.attachments = list('images');
  if (!task.attachments.every(isInside)) {
    fail('images');
  }
  return { name, owner: entry === undefined ? { path: path! } : { entry }, task };
}

/** Everything that differs from a new task, under the names used in the file. */
function toFields({ name, owner, task }: TaskFile): Record<string, unknown> {
  const { overrides, limits, capacity } = task;
  const filled = (items: readonly string[]) => items.length ? [...items] : undefined;
  const given = Object.entries(limits ?? {}).filter(([, value]) => value);
  return {
    name,
    entry: 'entry' in owner ? owner.entry : undefined,
    path: 'path' in owner ? owner.path : undefined,
    mode: task.mode,
    instruction: task.instruction || undefined,
    limits: given.length ? Object.fromEntries(given) : undefined,
    position: task.position,
    position_side: task.positionSide,
    viewpoint: task.viewpoint,
    pinned: filled(task.pinned),
    required: filled(task.required),
    excluded: filled(task.excluded),
    summarized: filled(task.summarized),
    images: filled(task.attachments),
    depth: overrides.depth,
    match_text: overrides.matchText,
    max_entries: overrides.candidateLimit,
    max_tokens: overrides.backgroundLimit,
    model_capacity: capacity && { ...capacity },
    section_order: isDeepStrictEqual(task.sectionOrder, SECTIONS) ? undefined : task.sectionOrder,
  };
}

/**
 * Writes a task. With the present text of the file, only the fields that changed are replaced, so
 * comments, line endings and fields of a later version stay.
 */
export function renderTaskFile(file: TaskFile, previous?: string): string {
  const source = previous?.replace(/\r\n/g, '\n');
  const doc: Document = source === undefined ? new Document({}) : parseDocument(source);
  const present = source === undefined ? {} : readFields(doc as Document.Parsed);
  let isChanged = previous === undefined;
  for (const [key, value] of Object.entries(toFields(file))) {
    if (value === undefined ? !(key in present) : isDeepStrictEqual(present[key], value)) {
      continue;
    }
    isChanged = true;
    if (value === undefined) {
      doc.delete(key);
    } else {
      doc.set(key, doc.createNode(value));
    }
  }
  if (!isChanged) {
    return previous!;
  }
  const text = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  return previous?.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
}

/** Whether a task holds nothing that the author chose. */
export function isUntouched(task: ContextTask): boolean {
  const render = (value: ContextTask) => JSON.stringify(
    toFields({ name: '', owner: { path: '' }, task: value }));
  return render(task) === render(createTask());
}
