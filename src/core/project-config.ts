import { LineCounter, parseDocument } from 'yaml';
import type { Document } from 'yaml';
import { checkSettings, findSetting, RELATION_CATEGORIES } from './config-check';
import type { ConfigPlace, ConfigWarning, RelationCategory } from './config-check';
import { parseImagePath } from './image-rules';
import type { ImageRule } from './image-rules';
import { PROPOSAL_DIRECTORY } from './proposal';

export interface EntryReference {
  /** Front matter key that stores plain IDs, kept as written in YAML. */
  field: string;
  target: string;
  /** Further types that fit as well. Never set together with one of the marks below. */
  also?: readonly string[];
  isMany: boolean;
  /** The entries in this field happen before the entry that holds it. */
  isStoryOrder?: true;
  /** Readers go through the entries in this field from first to last. */
  isReadingOrder?: true;
  /** The entry that holds the field applies from this event on. */
  isValidFrom?: true;
  /** The entry that holds the field applies until this event. */
  isValidUntil?: true;
  /** The characters in this field know the entry that holds it. */
  isKnown?: true;
  /** Only one of the entries in this field happens, after the entry that holds it. */
  isExclusive?: true;
}

/** Whether entries of a type fit a reference field. */
export function acceptsType(
  { target, also }: Pick<EntryReference, 'also'> & { target?: string }, type: string | undefined,
): boolean {
  return type === target || type !== undefined && also !== undefined && also.includes(type);
}

/** A number that authors give to a character or a relation, such as affection. */
export interface NumberField {
  /** Front matter key. */
  key: string;
  label: string;
  min?: number;
  max?: number;
  /** Each direction between the two ends has a number of its own. */
  isByDirection?: true;
}

export interface RelationKind {
  label: string;
  /** What the entries at the two ends are, such as apprentice and master. */
  from?: string;
  to?: string;
  /** Choosing the kind marks the entry as going both ways. */
  isMutual?: true;
  /** The start of the relation belongs to the group at its end. */
  isMembership?: true;
  /** For filtering only. Missing when the author chose none. */
  categories?: RelationCategory[];
}

/** A value that an author can choose. */
export type FieldChoice = string | number | boolean;

/** A field of the author's own, at the top level of the front matter. */
export interface CustomField {
  field: string;
  /** Left out when any value fits. */
  values?: FieldChoice[];
  isMany?: true;
}

export interface EntryType {
  key: string;
  label: string;
  prefix: string;
  directory: string;
  template?: string;
  references: EntryReference[];
  images: ImageRule[];
  /** Common kinds of a relation. Authors may also write any other. */
  kinds: RelationKind[];
  /** Numbers for what a character makes of another one. */
  attitudes: NumberField[];
  /** Numbers that both ends of a relation share. */
  sharedValues: NumberField[];
  /** Further fields, and `status` when the type has statuses of its own. */
  fields: CustomField[];
  /** False for types that the search for entries leaves out. */
  isSearched: boolean;
  /** False for types that only reach the background when the author picks an entry. */
  isInContext: boolean;
}

// Keys with a fixed meaning cannot be redeclared as name, search or reference fields.
export const RESERVED_FIELDS: readonly string[] = [
  'id', 'type', 'status', 'name_status', 'aliases', 'former_names', 'keywords',
  'visibility', 'external_use', 'known_by', 'summary', 'summary_short', 'summary_hash', '__proto__',
];

export const CONTEXT_MODES = ['new-character', 'new-chapter', 'free-ideas'] as const;
export type ContextMode = typeof CONTEXT_MODES[number];

/** A writing mode that the author adds to the built-in ones. */
export interface CustomMode {
  key: string;
  label: string;
  /** Says in the menu what the mode is for. */
  description?: string;
  /** Types whose directly related entries come before others. */
  priorityTypes: string[];
  /** Numbers left out use those of a new character. */
  depth?: number;
  maxEntries?: number;
  maxTokens?: number;
  /** Handed over before the author's own instructions. */
  instruction?: string;
}

/** A front matter key whose values must differ between all entries of the types. */
export interface UniqueField {
  field: string;
  types: string[];
}

export interface ProjectConfig {
  projectId: string;
  language: string;
  nameField: string;
  /** Further front matter keys whose text can be searched, such as names in other languages. */
  searchFields: string[];
  exclude: string[];
  /** Folders whose Markdown files only queries read, without making them entries. */
  queryDirectories: string[];
  /** Whether files with neither an ID nor a type are left alone instead of reported. */
  ignoresPlainFiles: boolean;
  /** Front matter keys, at any depth, whose IDs do not express a relation. */
  ignoredReferences: string[];
  uniqueFields: UniqueField[];
  /** Layers of relations that background follows. Modes left out keep the built-in number. */
  contextDepth: Partial<Record<ContextMode, number>>;
  /** Writing modes of this project, in the order of the file. */
  contextModes: CustomMode[];
  types: EntryType[];
  /** Settings without effect. The project works regardless. */
  warnings: ConfigWarning[];
}

/** Why a setting cannot be used. The editor turns each reason into a sentence. */
export type ConfigReason =
  | 'missing' | 'text' | 'list' | 'mapping' | 'flag' | 'number' | 'whole-number' | 'positive-number'
  | 'yaml' | 'yaml-tab' | 'yaml-duplicate' | 'yaml-alias'
  | 'version' | 'version-newer'
  | 'choice' | 'path' | 'prefix' | 'mode' | 'image-path' | 'range'
  | 'taken' | 'nested' | 'repeated' | 'once' | 'both-ends' | 'both-orders'
  | 'target-unknown' | 'target-same-type' | 'target-character' | 'target-without-order'
  | 'also-marked' | 'needs-many' | 'needs-one' | 'needs-ends' | 'needs-group' | 'character-only';

export class ConfigError extends Error {
  /** Set once the whole file is known. */
  place?: ConfigPlace;
  /** Misspelled settings, which often are the real cause. */
  warnings: ConfigWarning[] = [];

  constructor(
    readonly field: string,
    readonly reason: ConfigReason = 'missing',
    /** What the YAML parser says, in English. */
    readonly detail?: string,
  ) {
    super(field + ' (' + (detail ?? reason) + ')');
  }
}

function mapping(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(field, value === undefined || value === null ? 'missing' : 'mapping');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    const isEmpty = value === undefined || value === null || typeof value === 'string';
    throw new ConfigError(field, isEmpty ? 'missing' : 'text');
  }
  return value.trim();
}

// Paths of the fields that story-fields.ts reads from entries with a reading order.
const READ_FIELDS: readonly string[] = ['scenes', 'unlock', 'unlock_note', 'requires'];

function list(value: unknown, field: string): unknown[] {
  if (value !== undefined && value !== null && !Array.isArray(value)) {
    throw new ConfigError(field, 'list');
  }
  return value ?? [];
}

function flag(value: unknown, field: string): boolean {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new ConfigError(field, 'flag');
  }
  return value === true;
}

function references(
  value: unknown, owner: string, types: readonly string[],
): EntryReference[] {
  if (value === undefined) {
    return [];
  }
  return Object.entries(mapping(value, owner + '.references')).map(([field, item]) => {
    const name = owner + '.references.' + field;
    const data = mapping(item, name);
    // Only top-level fields can be declared. A path would never match one, so reject it here.
    if (RESERVED_FIELDS.includes(field) || field.includes('.')) {
      throw new ConfigError(name, field.includes('.') ? 'nested' : 'taken');
    }
    const target = text(data.target, name + '.target');
    const further = list(data.also, name + '.also').map((item, position) => {
      const place = name + '.also[' + position + ']';
      const type = text(item, place);
      if (!types.includes(type)) {
        throw new ConfigError(place, 'target-unknown');
      }
      return type;
    });
    const also = [...new Set(further)].filter((type) => type !== target);
    const isMany = flag(data.many, name + '.many');
    const isStoryOrder = flag(data.story_order, name + '.story_order');
    const isReadingOrder = flag(data.reading_order, name + '.reading_order');
    const isValidFrom = flag(data.valid_from, name + '.valid_from');
    const isValidUntil = flag(data.valid_until, name + '.valid_until');
    const isKnown = flag(data.knows, name + '.knows');
    const isExclusive = flag(data.exclusive, name + '.exclusive');
    // Only characters can know something.
    if (isKnown && target !== 'character') {
      throw new ConfigError(name + '.knows', 'target-character');
    }
    // Earlier and later only compare entries of one type.
    if (isStoryOrder && target !== owner) {
      throw new ConfigError(name + '.story_order', 'target-same-type');
    }
    if (isReadingOrder && !isMany) {
      throw new ConfigError(name + '.reading_order', 'needs-many');
    }
    // Each branch begins with an entry of the same story, and one alone excludes nothing.
    if (isExclusive && (target !== owner || !isMany)) {
      throw new ConfigError(name + '.exclusive', isMany ? 'target-same-type' : 'needs-many');
    }
    // The same entries cannot come both before and after the one that holds them.
    if (isExclusive && isStoryOrder) {
      throw new ConfigError(name + '.exclusive', 'both-orders');
    }
    // Several events would not say which of them counts.
    if (isMany && (isValidFrom || isValidUntil)) {
      throw new ConfigError(name + (isValidFrom ? '.valid_from' : '.valid_until'), 'needs-one');
    }
    if (isValidFrom && isValidUntil) {
      throw new ConfigError(name + '.valid_until', 'both-ends');
    }
    // Order, time and knowledge only make sense for entries of one type.
    if (also.length && (isStoryOrder || isReadingOrder || isValidFrom || isValidUntil || isKnown ||
        isExclusive)) {
      throw new ConfigError(name + '.also', 'also-marked');
    }
    return {
      field, target, isMany,
      ...(also.length ? { also } : {}),
      ...(isStoryOrder ? { isStoryOrder } : {}),
      ...(isReadingOrder ? { isReadingOrder } : {}),
      ...(isValidFrom ? { isValidFrom } : {}),
      ...(isValidUntil ? { isValidUntil } : {}),
      ...(isKnown ? { isKnown } : {}),
      ...(isExclusive ? { isExclusive } : {}),
    };
  });
}

function images(value: unknown, owner: string, fields: readonly EntryReference[]): ImageRule[] {
  const name = owner + '.images';
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ConfigError(name, 'list');
  }
  return value.map((item, position) => {
    const field = name + '[' + position + ']';
    const data = mapping(item, field);
    const segments = parseImagePath(
      text(data.path, field + '.path'), fields.map((reference) => reference.field));
    if (!segments) {
      throw new ConfigError(field + '.path', 'image-path');
    }
    return { label: text(data.label, field + '.label'), segments };
  });
}

function kinds(
  value: unknown, owner: string, fields: readonly EntryReference[],
): RelationKind[] {
  const name = owner + '.kinds';
  if (value === undefined) {
    return [];
  }
  // Kinds describe what lies between two ends, so a type without them has none.
  if (!Array.isArray(value)) {
    throw new ConfigError(name, 'list');
  }
  if (!['from', 'to'].every((end) => fields.some(({ field }) => field === end))) {
    throw new ConfigError(name, 'needs-ends');
  }
  const labels = new Set<string>();
  return value.map((item: unknown, position) => {
    const field = name + '[' + position + ']';
    const data = typeof item === 'string' ? { label: item } : mapping(item, field);
    const label = text(data.label, field + '.label');
    if (labels.has(label)) {
      throw new ConfigError(field + '.label', 'repeated');
    }
    labels.add(label);
    const isMutual = flag(data.mutual, field + '.mutual');
    const isMembership = flag(data.membership, field + '.membership');
    if (isMembership && !fields.some((end) =>
      end.field === 'to' && acceptsType(end, 'organization'))) {
      throw new ConfigError(field + '.membership', 'needs-group');
    }
    // A category of a newer version only gets a warning, so the project still opens.
    const categories = [...new Set(list(data.categories, field + '.categories')
      .map((category) => text(category, field + '.categories')))]
      .flatMap((name) => RELATION_CATEGORIES.find((category) => category === name) ?? []);
    return {
      label,
      ...(data.from === undefined ? {} : { from: text(data.from, field + '.from') }),
      ...(data.to === undefined ? {} : { to: text(data.to, field + '.to') }),
      ...(isMutual ? { isMutual } : {}),
      ...(isMembership ? { isMembership } : {}),
      ...(categories.length ? { categories } : {}),
    };
  });
}

function numberFields(
  value: unknown, name: string, taken: readonly string[], canSplit = false,
): NumberField[] {
  return Object.entries(value === undefined ? {} : mapping(value, name)).map(([key, item]) => {
    const field = name + '.' + key;
    const data = mapping(item, field);
    if (taken.includes(key) || key.includes('.')) {
      throw new ConfigError(field, key.includes('.') ? 'nested' : 'taken');
    }
    const limit = (side: 'min' | 'max') => {
      const number = data[side];
      if (number !== undefined && (typeof number !== 'number' || !Number.isFinite(number))) {
        throw new ConfigError(field + '.' + side, 'number');
      }
      return number as number | undefined;
    };
    const [min, max] = [limit('min'), limit('max')];
    if (min !== undefined && max !== undefined && min > max) {
      throw new ConfigError(field + '.max', 'range');
    }
    const isByDirection = canSplit && flag(data.by_direction, field + '.by_direction');
    return {
      key, label: text(data.label, field + '.label'),
      ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }),
      ...(isByDirection ? { isByDirection } : {}),
    };
  });
}

/** Only characters have attitudes, and only something with two ends can be shared. */
function numbers(
  item: Record<string, unknown>, owner: string, fields: readonly EntryReference[],
): Pick<EntryType, 'attitudes' | 'sharedValues'> {
  const names = fields.map(({ field }) => field);
  if (item.attitudes !== undefined && (owner !== 'character' || names.includes('attitudes'))) {
    throw new ConfigError(
      owner + '.attitudes', owner === 'character' ? 'taken' : 'character-only');
  }
  if (item.shared_values !== undefined && !['from', 'to'].every((end) => names.includes(end))) {
    throw new ConfigError(owner + '.shared_values', 'needs-ends');
  }
  return {
    attitudes: numberFields(item.attitudes, owner + '.attitudes', ['to', '__proto__']),
    sharedValues: numberFields(item.shared_values, owner + '.shared_values',
      [...RESERVED_FIELDS, ...names, 'kind', 'mutual'], true),
  };
}

function customFields(
  value: unknown, owner: string, { references: declared, attitudes, sharedValues }:
  Pick<EntryType, 'references' | 'attitudes' | 'sharedValues'>,
): CustomField[] {
  const names = declared.map(({ field }) => field);
  const taken = [
    ...RESERVED_FIELDS.filter((field) => field !== 'status'), ...names,
    ...(attitudes.length ? ['attitudes'] : []), ...sharedValues.map(({ key }) => key),
    ...(['from', 'to'].every((end) => names.includes(end))
      ? ['kind', 'mutual', 'applies_to_members'] : []),
    ...(declared.some(({ isStoryOrder }) => isStoryOrder) ? ['loop_start'] : []),
  ];
  return Object.entries(value === undefined ? {} : mapping(value, owner + '.fields'))
    .map(([field, item]) => {
      const name = owner + '.fields.' + field;
      if (taken.includes(field) || field.includes('.')) {
        throw new ConfigError(name, field.includes('.') ? 'nested' : 'taken');
      }
      const data = mapping(item, name);
      const isMany = flag(data.many, name + '.many');
      // Worldbook reads the status itself, as one word.
      const isStatus = field === 'status';
      if (isStatus && isMany) {
        throw new ConfigError(name + '.many', 'needs-one');
      }
      if (data.values === undefined && !isStatus) {
        return { field, ...(isMany ? { isMany } : {}) };
      }
      const values: FieldChoice[] = [];
      list(data.values, name + '.values').forEach((choice, position) => {
        const place = name + '.values[' + position + ']';
        const isOther = typeof choice === 'boolean' ||
          typeof choice === 'number' && Number.isFinite(choice);
        if (!isStatus && !isOther && typeof choice !== 'string') {
          throw new ConfigError(place, 'choice');
        }
        const entry = isOther && !isStatus ? choice as number | boolean : text(choice, place);
        if (values.includes(entry)) {
          throw new ConfigError(place, 'repeated');
        }
        values.push(entry);
      });
      if (!values.length) {
        throw new ConfigError(name + '.values');
      }
      return { field, values, ...(isMany ? { isMany } : {}) };
    });
}

function contextDepth(value: unknown): ProjectConfig['contextDepth'] {
  const { depth } = value === undefined ? {} : mapping(value, 'context');
  const result: ProjectConfig['contextDepth'] = {};
  for (const [key, layers] of Object.entries(
    depth === undefined ? {} : mapping(depth, 'context.depth'))) {
    const mode = CONTEXT_MODES.find((name) => name === key);
    if (!mode || !Number.isSafeInteger(layers) || Number(layers) < 0) {
      throw new ConfigError('context.depth.' + key, mode ? 'whole-number' : 'mode');
    }
    result[mode] = Number(layers);
  }
  return result;
}

function contextModes(value: unknown, types: readonly EntryType[]): CustomMode[] {
  const { modes } = value === undefined ? {} : mapping(value, 'context');
  return Object.entries(modes === undefined ? {} : mapping(modes, 'context.modes'))
    .map(([key, data]) => {
      const field = 'context.modes.' + key;
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(key)) {
        throw new ConfigError(field, 'prefix');
      }
      if (CONTEXT_MODES.some((name) => name === key)) {
        throw new ConfigError(field, 'taken');
      }
      const item = mapping(data, field);
      const words = (name: string) =>
        item[name] === undefined ? undefined : text(item[name], field + '.' + name);
      const count = (name: string, least: 0 | 1) => {
        const number = item[name];
        if (number !== undefined && (!Number.isSafeInteger(number) || Number(number) < least)) {
          throw new ConfigError(field + '.' + name, least ? 'positive-number' : 'whole-number');
        }
        return number === undefined ? undefined : Number(number);
      };
      const priorityTypes = list(item.priority_types, field + '.priority_types')
        .map((type, position) => {
          const place = field + '.priority_types[' + position + ']';
          const name = text(type, place);
          if (!types.some((candidate) => candidate.key === name)) {
            throw new ConfigError(place, 'target-unknown');
          }
          return name;
        });
      return {
        key,
        label: text(item.label, field + '.label'),
        description: words('description'),
        priorityTypes: [...new Set(priorityTypes)],
        depth: count('depth', 0),
        maxEntries: count('max_entries', 1),
        maxTokens: count('max_tokens', 1),
        instruction: words('instruction'),
      };
    });
}

function uniqueFields(value: unknown, types: readonly EntryType[]): UniqueField[] {
  return list(value, 'unique_fields').map((item, position) => {
    const name = 'unique_fields[' + position + ']';
    const data = mapping(item, name);
    const field = text(data.field, name + '.field');
    if (field.includes('.') || RESERVED_FIELDS.includes(field)) {
      throw new ConfigError(name + '.field', field.includes('.') ? 'nested' : 'taken');
    }
    const keys = list(data.types, name + '.types').map((type, index) => {
      const place = name + '.types[' + index + ']';
      const key = text(type, place);
      if (!types.some((candidate) => candidate.key === key)) {
        throw new ConfigError(place, 'target-unknown');
      }
      return key;
    });
    // Without a type, the rule would silently check nothing.
    if (!keys.length) {
      throw new ConfigError(name + '.types');
    }
    return { field, types: [...new Set(keys)] };
  });
}

// Use portable project-relative paths, including when reading Windows projects elsewhere.
function relativePath(value: unknown, field: string): string {
  const path = text(value, field);
  for (const segment of path.split('/')) {
    if (!segment || /[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) ||
        /^(?:\.git|con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)) {
      throw new ConfigError(field, 'path');
    }
  }
  return path;
}

export function parseProjectConfig(source: string): ProjectConfig {
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines, prettyErrors: false });
  const [problem] = [...doc.errors, ...doc.warnings];
  if (problem) {
    const error = new ConfigError('YAML', problem.code === 'TAB_AS_INDENT' ? 'yaml-tab'
      : problem.code === 'DUPLICATE_KEY' ? 'yaml-duplicate' : 'yaml', problem.message);
    const { line, col } = lines.linePos(problem.pos[0]);
    error.place = { line, column: col, length: problem.pos[1] - problem.pos[0] };
    throw error;
  }
  try {
    return { ...readConfig(doc), warnings: checkSettings(doc, lines) };
  } catch (error) {
    if (error instanceof ConfigError) {
      error.place = findSetting(doc, lines, error.field);
      // A newer format may have settings that this version does not know.
      error.warnings = error.reason === 'version-newer' ? [] : checkSettings(doc, lines);
    }
    throw error;
  }
}

function readConfig(doc: Document.Parsed): Omit<ProjectConfig, 'warnings'> {
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new ConfigError('YAML', 'yaml-alias');
  }
  const data = mapping(raw, 'config.yaml');
  const version = data.schema_version;
  if (version !== 1) {
    throw new ConfigError('schema_version', version === undefined || version === null ? 'missing'
      : Number(version) > 1 ? 'version-newer' : 'version');
  }
  const entries = Object.entries(mapping(data.types, 'types'));
  if (!entries.length) {
    throw new ConfigError('types');
  }
  const types = entries.map(([key, value]) => {
    const item = mapping(value, key);
    const prefix = text(item.prefix, key + '.prefix');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(prefix)) {
      throw new ConfigError(key + '.prefix', 'prefix');
    }
    const declared = references(item.references, key, entries.map(([type]) => type.trim()));
    const counted = numbers(item, key, declared);
    return {
      key: text(key, 'types'),
      label: text(item.label, key + '.label'),
      prefix,
      directory: relativePath(item.directory, key + '.directory'),
      template: item.template === undefined
        ? undefined
        : relativePath(item.template, key + '.template'),
      references: declared,
      images: images(item.images, key, declared),
      kinds: kinds(item.kinds, key, declared),
      ...counted,
      fields: customFields(item.fields, key, { references: declared, ...counted }),
      isSearched: item.search === undefined || flag(item.search, key + '.search'),
      isInContext: item.context === undefined || flag(item.context, key + '.context'),
    };
  });
  const nameField = text(data.name_field, 'name_field');
  if (RESERVED_FIELDS.includes(nameField)) {
    throw new ConfigError('name_field', 'taken');
  }
  const searchFields = list(data.search_fields, 'search_fields');
  const searchKeys = [...new Set(searchFields.map((key) => text(key, 'search_fields')))];
  if (searchKeys.some((key) => key === nameField || RESERVED_FIELDS.includes(key))) {
    throw new ConfigError('search_fields', 'taken');
  }
  const ignored = list(data.ignore_references, 'ignore_references');
  const ignoredReferences = [...new Set(ignored.map((key) => text(key, 'ignore_references')))];
  // Declaring and ignoring the same key would contradict each other. Paths are not supported.
  if (ignoredReferences.some((key) => key.includes('.') || RESERVED_FIELDS.includes(key) ||
      types.some(({ references: declared }) => declared.some(({ field }) => field === key)))) {
    throw new ConfigError('ignore_references',
      ignoredReferences.some((key) => key.includes('.')) ? 'nested' : 'taken');
  }
  for (const type of types) {
    // The same key cannot hold a name and a number.
    const names = [nameField, ...searchKeys];
    if (type.attitudes.length && names.includes('attitudes')) {
      throw new ConfigError(type.key + '.attitudes', 'taken');
    }
    const taken = type.sharedValues.find(({ key }) => names.includes(key));
    if (taken) {
      throw new ConfigError(type.key + '.shared_values.' + taken.key, 'taken');
    }
    if (type.fields.some(({ field }) => field === nameField)) {
      throw new ConfigError(type.key + '.fields.' + nameField, 'taken');
    }
    for (const [key, name] of [
      ['isValidFrom', 'valid_from'], ['isValidUntil', 'valid_until'],
    ] as const) {
      const [first, second] = type.references.filter((reference) => reference[key]);
      const target = types.find((candidate) => candidate.key === first?.target);
      // Without an order of its targets, the field could never say what is earlier.
      const wrong = second ??
        (target && !target.references.some(({ isStoryOrder }) => isStoryOrder) ? first : undefined);
      if (wrong) {
        throw new ConfigError(type.key + '.references.' + wrong.field + '.' + name,
          second ? 'once' : 'target-without-order');
      }
    }
    const exclusive = type.references.find(({ isExclusive }) => isExclusive);
    if (exclusive && !type.references.some(({ isStoryOrder }) => isStoryOrder)) {
      throw new ConfigError(
        type.key + '.references.' + exclusive.field + '.exclusive', 'target-without-order');
    }
    for (const reference of type.references) {
      const field = type.key + '.references.' + reference.field;
      if (reference.field === nameField || searchKeys.includes(reference.field)) {
        throw new ConfigError(field, 'taken');
      }
      const target = types.find((candidate) => candidate.key === reference.target);
      if (!target) {
        throw new ConfigError(field + '.target', 'target-unknown');
      }
      const taken = reference.isReadingOrder &&
        target.references.find((other) => READ_FIELDS.includes(other.field));
      if (taken) {
        throw new ConfigError(target.key + '.references.' + taken.field, 'taken');
      }
      const custom = reference.isReadingOrder &&
        target.fields.find((other) => READ_FIELDS.includes(other.field));
      if (custom) {
        throw new ConfigError(target.key + '.fields.' + custom.field, 'taken');
      }
    }
  }
  const exclude = list(data.exclude, 'exclude');
  const queryDirectories = list(data.query_directories, 'query_directories')
    .map((path, at) => relativePath(path, `query_directories[${at}]`));
  return {
    projectId: text(data.project_id, 'project_id'),
    language: text(data.language, 'language'),
    nameField,
    searchFields: searchKeys,
    exclude: [...new Set([
      PROPOSAL_DIRECTORY, ...exclude.map((path) => relativePath(path, 'exclude')),
    ])],
    queryDirectories: [...new Set(queryDirectories)],
    ignoresPlainFiles: flag(data.ignore_plain_files, 'ignore_plain_files'),
    ignoredReferences,
    uniqueFields: uniqueFields(data.unique_fields, types),
    contextDepth: contextDepth(data.context),
    contextModes: contextModes(data.context, types),
    types,
  };
}
