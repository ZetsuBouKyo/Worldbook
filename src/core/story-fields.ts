import type {
  EntryDiagnosticCode, ParsedReference, ReferenceValue, SourcePosition,
} from './entry-parser';
import type { ProjectConfig } from './project-config';

/** What a scene or another entry does for a storyline. The words are front matter keys. */
export const CLUE_ROLES = ['plants', 'hints', 'pays_off'] as const;
export type ClueRole = (typeof CLUE_ROLES)[number];

export const PROGRESS_STATES =
  ['planned', 'planted', 'partial', 'resolved', 'open', 'dropped'] as const;

const SCENE_LISTS = ['events', 'mentions', 'reveals', ...CLUE_ROLES] as const;
export type SceneList = (typeof SCENE_LISTS)[number];

/** One entry of the `scenes` list. The list decides the order in which readers see them. */
export interface Scene extends SourcePosition, Record<SceneList, ReferenceValue[]> {
  /** Heading in the text. Missing while the scene is only planned. */
  heading?: SourcePosition & { text: string };
  /** The scene exists only in some branches or versions, so readers may not see it. */
  scope?: string;
}

/** Chapters to read first. All of them, unless `count` is lower than their number. */
export interface UnlockRule {
  options: ReferenceValue[];
  count: number;
}

export interface Clue {
  in: ReferenceValue;
  heading?: SourcePosition & { text: string };
  role: ClueRole;
}

export interface StoryData {
  scenes: Scene[];
  unlock: UnlockRule[];
  unlockNote?: string;
  /** What readers must know. Text that is no ID cannot be checked. */
  requires: ReferenceValue[];
}

/** A field with a fixed meaning. Nested fields have a path such as `scenes.events`. */
export interface StoryField {
  path: string;
  /** Empty when entries of any type fit. */
  target: string;
  isMany: boolean;
  /** Values can also be plain sentences. */
  isText?: true;
}

/** Types whose order some list decides, for example chapters. */
function listReadTypes(config: ProjectConfig): Set<string> {
  return new Set(config.types.flatMap(({ references }) =>
    references.filter(({ isReadingOrder }) => isReadingOrder).map(({ target }) => target)));
}

export function isReadType(config: ProjectConfig, type: string | undefined): boolean {
  return type !== undefined && listReadTypes(config).has(type);
}

/** Other types may use the same names in their own way, so they get no such fields. */
export function listStoryFields(config: ProjectConfig, type: string | undefined): StoryField[] {
  // A project without this type cannot be asked to use it.
  const known = (key: string) => config.types.some((item) => item.key === key) ? key : '';
  const list = (path: string, target: string) => ({ path, target, isMany: true });
  // Only a project with several kinds of chapters leaves open which one is meant.
  const readTypes = [...listReadTypes(config)];
  const readType = readTypes.length === 1 ? readTypes[0]! : '';
  return [
    ...(isReadType(config, type)
      ? [
          list('scenes.events', known('event')),
          list('scenes.mentions', known('event')),
          { ...list('scenes.reveals', ''), isText: true as const },
          ...CLUE_ROLES.map((role) => list('scenes.' + role, known('storyline'))),
          list('unlock', readType),
          list('unlock.any', readType),
          { ...list('requires', ''), isText: true as const },
        ]
      : []),
    ...(type === 'storyline' ? [{ path: 'clues.in', target: '', isMany: false }] : []),
  ];
}

export interface FieldReader {
  readonly fields: Record<string, unknown>;
  locate(path: unknown[]): SourcePosition;
  report(code: EntryDiagnosticCode, field: string, path?: unknown[]): void;
  /** Reads a list at a path and reports items that are not text. */
  listAt(path: unknown[], value: unknown): ReferenceValue[];
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

/** Reads optional text at a path. */
function textAt(
  reader: FieldReader, path: unknown[], value: unknown,
): (SourcePosition & { text: string }) | undefined {
  if (isBlank(value)) {
    return undefined;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    reader.report('field-invalid', path.filter((part) => typeof part === 'string').join('.'), path);
    return undefined;
  }
  return { text: String(value).trim(), ...reader.locate(path) };
}

function readScenes(reader: FieldReader): Scene[] {
  const { scenes } = reader.fields;
  if (isBlank(scenes)) {
    return [];
  }
  if (!Array.isArray(scenes)) {
    reader.report('field-invalid', 'scenes');
    return [];
  }
  return scenes.flatMap((item: unknown, position): Scene[] => {
    const path = ['scenes', position];
    if (!isMapping(item)) {
      reader.report('field-invalid', 'scenes', path);
      return [];
    }
    const heading = textAt(reader, [...path, 'heading'], item.heading);
    const scope = textAt(reader, [...path, 'scope'], item.scope);
    const list = (key: SceneList) => reader.listAt([...path, key], item[key])
      .map((value) => ({ ...value, scene: heading?.text ?? '#' + (position + 1) }));
    return [{
      ...reader.locate(path),
      ...(heading ? { heading } : {}),
      ...(scope ? { scope: scope.text } : {}),
      events: list('events'), mentions: list('mentions'), reveals: list('reveals'),
      plants: list('plants'), hints: list('hints'), pays_off: list('pays_off'),
    }];
  });
}

function readUnlock(reader: FieldReader): UnlockRule[] {
  const { unlock } = reader.fields;
  if (isBlank(unlock)) {
    return [];
  }
  if (!Array.isArray(unlock)) {
    reader.report('field-invalid', 'unlock');
    return [];
  }
  return unlock.flatMap((item: unknown, position): UnlockRule[] => {
    const path = ['unlock', position];
    if (typeof item === 'string' && item.trim()) {
      return [{ options: [{ id: item.trim(), ...reader.locate(path) }], count: 1 }];
    }
    if (!isMapping(item) || !Array.isArray(item.any)) {
      reader.report('field-invalid', 'unlock', path);
      return [];
    }
    const options = reader.listAt([...path, 'any'], item.any);
    const count = item.count ?? 1;
    if (!Number.isInteger(count) || Number(count) < 1 || Number(count) > item.any.length) {
      reader.report('field-invalid', 'unlock.count', [...path, 'count']);
      return [];
    }
    return [{ options, count: Number(count) }];
  });
}

/** Clues without `in` belong to the author's own notes and are left alone. */
function readClues(reader: FieldReader): Clue[] {
  const { clues } = reader.fields;
  return (Array.isArray(clues) ? clues : []).flatMap((item: unknown, position): Clue[] => {
    if (!isMapping(item) || isBlank(item.in)) {
      return [];
    }
    const path = ['clues', position];
    const { role } = item;
    if (typeof item.in !== 'string') {
      reader.report('field-invalid', 'clues.in', [...path, 'in']);
      return [];
    }
    if (!CLUE_ROLES.includes(role as ClueRole)) {
      reader.report('field-invalid', 'clues.role',
        role === undefined ? path : [...path, 'role']);
      return [];
    }
    const heading = textAt(reader, [...path, 'heading'], item.heading);
    return [{
      in: { id: item.in.trim(), ...reader.locate([...path, 'in']) },
      role: role as ClueRole,
      ...(heading ? { heading } : {}),
    }];
  });
}

export interface StoryFields {
  story?: StoryData;
  clues?: Clue[];
  /** The same IDs by field, so that they count like those of declared fields. */
  references: ParsedReference[];
}

export function readStoryFields(
  reader: FieldReader, config: ProjectConfig, type: string | undefined,
): StoryFields {
  const story: StoryData | undefined = isReadType(config, type)
    ? {
        scenes: readScenes(reader),
        unlock: readUnlock(reader),
        unlockNote: textAt(reader, ['unlock_note'], reader.fields.unlock_note)?.text,
        requires: reader.listAt(['requires'], reader.fields.requires),
      }
    : undefined;
  const clues = type === 'storyline' ? readClues(reader) : undefined;
  const valuesOf = (path: string): ReferenceValue[] => {
    const [field, key] = path.split('.');
    switch (field) {
      case 'scenes':
        return story!.scenes.flatMap((scene) => scene[key as SceneList]);
      case 'unlock':
        // Written as `any` or directly in the list. Either way the chapter is an option.
        return key ? [] : story!.unlock.flatMap(({ options }) => options);
      case 'requires':
        return story!.requires;
      default:
        return clues!.map((clue) => clue.in);
    }
  };
  return {
    ...(story ? { story } : {}),
    ...(clues?.length ? { clues } : {}),
    references: listStoryFields(config, type).flatMap(({ path, target, isText }) => {
      const values = valuesOf(path);
      return values.length
        ? [{ field: path, target, values, ...(isText ? { isText } : {}) }]
        : [];
    }),
  };
}
