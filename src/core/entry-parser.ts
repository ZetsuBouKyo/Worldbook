import { isNode, parseDocument, visit } from 'yaml';
import type { Document } from 'yaml';
import { readFrontMatter } from './entry';
import { getEntryName } from './entry-name';
import {
  EXTERNAL_USES, MEMBER_ENDS, NAME_STATUSES, STATUSES, VISIBILITIES,
} from './fixed-values';
import type { MemberEnds } from './fixed-values';
import { listFieldIds } from './front-matter-ids';
import { findHeadings } from './headings';
import { readKnowledge } from './knowledge-fields';
import type { KnowledgeRecord } from './knowledge-fields';
import { readAttitudes, readSharedNumbers } from './number-fields';
import type { Attitude, RecordedNumber } from './number-fields';
import { RESERVED_FIELDS } from './project-config';
import type { EntryType, ProjectConfig } from './project-config';
import { isRelationType } from './relation-kinds';
import { listStoryFields, readStoryFields } from './story-fields';
import type { Clue, StoryData } from './story-fields';
import { findWikilinks, maskNonProse } from './wikilinks';

export type Visibility = (typeof VISIBILITIES)[number];
export type ExternalUse = (typeof EXTERNAL_USES)[number];
export type NameStatus = (typeof NAME_STATUSES)[number];

export type EntryDiagnosticCode =
  | 'front-matter-missing'
  | 'front-matter-unclosed'
  | 'yaml-syntax'
  | 'yaml-alias'
  | 'front-matter-not-mapping'
  | 'field-missing'
  | 'field-invalid'
  /** A value that the type does not list for a field of its own. */
  | 'value-unlisted'
  /** Several values in a field that the type declares for one. */
  | 'value-not-single'
  | 'number-out-of-range'
  /** A number whose name the configuration does not declare. */
  | 'number-undeclared'
  /** Several numbers without an event, so none of them can be the first. */
  | 'initial-number-repeated'
  /** Two items of `attitudes` are about the same character. */
  | 'attitude-repeated'
  /** Only relations can apply to the members of a group. */
  | 'members-without-relation'
  | 'type-unknown'
  | 'parse-failed'
  | 'file-unreadable';

/** Lines and columns count from 1 over the whole file; columns are UTF-16 code units. */
export interface SourcePosition {
  line: number;
  column: number;
}

export interface EntryDiagnostic extends SourcePosition {
  code: EntryDiagnosticCode;
  /** Front matter key the problem belongs to, as written in YAML. */
  field?: string;
  /** Code reported by the YAML parser, such as `DUPLICATE_KEY`. */
  yamlCode?: string;
  /** First line of the value, as written in YAML. */
  value?: string;
}

export interface ReferenceValue extends SourcePosition {
  id: string;
  /** Heading or number of the scene that holds the value. */
  scene?: string;
}

export interface ParsedLink extends ReferenceValue {
  /** Set inside code or an HTML comment, where a link may only be an example or a note. */
  isInactive?: true;
  /** Heading named after the `#`. */
  section?: EntryHeading;
}

export interface EntryHeading extends SourcePosition {
  text: string;
}

export interface ParsedReference {
  field: string;
  /** Empty when entries of any type fit. */
  target: string;
  /** Further types that fit as well. */
  also?: readonly string[];
  values: ReferenceValue[];
  /** Values can also be plain sentences, so only a generated ID must have an entry. */
  isText?: true;
}

/** An ID in a field that the configuration does not declare. */
export interface UndeclaredValue extends ReferenceValue {
  /** Names of the fields around it, such as `shifts.keeper`. */
  field: string;
}

export interface SearchName {
  /** Front matter key, as listed in `search_fields`. */
  key: string;
  value: string;
}

/** Text or number that the configuration wants to be unique. */
export interface UniqueValue extends SourcePosition {
  /** Front matter key, as listed in `unique_fields`. */
  field: string;
  value: string;
}

export interface ParsedEntry {
  id: string;
  idPosition: SourcePosition;
  /** Undefined when the type is missing, invalid or not declared in the project. */
  type?: string;
  /** One of `STATUSES`, or of the statuses that the type declares instead. */
  status?: string;
  /** Value of the configured name field, or the ID when it is empty. */
  name: string;
  nameStatus?: NameStatus;
  aliases: string[];
  formerNames: string[];
  /** Filled values of the project's `search_fields`. They never match in text on their own. */
  searchNames: SearchName[];
  /** Filled values of the `unique_fields` that apply to this type. */
  uniqueValues: UniqueValue[];
  keywords: string[];
  /** Words for filtering only. They never match in text. */
  tags: string[];
  visibility: Visibility;
  /** Unset means `confirm`. An unreadable value means `forbidden`, so a typo cannot leak text. */
  externalUse: ExternalUse;
  /** What characters make of this entry. Undefined means that nobody recorded it. */
  knownBy?: KnowledgeRecord[];
  /** What the character makes of others. Only read when the type declares it. */
  attitudes?: Attitude[];
  /** Numbers that both ends of a relation share. */
  sharedNumbers: RecordedNumber[];
  /** The ends of a relation whose members it also applies to. */
  appliesToMembers?: SourcePosition & { ends: MemberEnds };
  /** The circle of events that this one is part of begins here. */
  loopStart?: SourcePosition;
  summary?: string;
  summaryShort?: string;
  /** Fingerprint of the text for which the author confirmed the summary. */
  summaryHash?: string;
  references: ParsedReference[];
  /** Scenes and conditions. Only entries whose type has a reading order have them. */
  story?: StoryData;
  /** Places that a storyline lists itself. */
  clues?: Clue[];
  /**
   * Values of other fields with the form of a generated ID. They count as references only while an
   * entry uses the ID; listUndeclaredReferences checks that.
   */
  undeclared: UndeclaredValue[];
  /** IDs linked from the text as `[[ID]]`, `[[ID#heading]]` or `[[ID|text]]`. */
  links: ParsedLink[];
  /** Headings of the text, in order. */
  headings: EntryHeading[];
  /** Every front matter key, including ones Worldbook does not know. */
  fields: Readonly<Record<string, unknown>>;
  /** YAML of the front matter, as written. */
  frontMatter: string;
  /** Markdown after the front matter. */
  body: string;
  /** Line of the file on which `body` starts. */
  bodyLine: number;
}

export interface EntryParseResult {
  /** Missing only when the file cannot be identified as an entry. */
  entry?: ParsedEntry;
  /** Neither the ID nor the type is filled in, so the file may not be meant as an entry. */
  isPlain?: true;
  diagnostics: EntryDiagnostic[];
}

function positionAt(text: string, offset: number): SourcePosition {
  let line = 1;
  let start = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset;
    index = text.indexOf('\n', index + 1)) {
    line++;
    start = index + 1;
  }
  return { line, column: offset - start + 1 };
}

class EntryReader {
  readonly diagnostics: EntryDiagnostic[] = [];

  constructor(
    private readonly markdown: string,
    private readonly doc: Document,
    private readonly offset: number,
    readonly fields: Record<string, unknown>,
  ) {}

  locate(path: unknown[]): SourcePosition {
    const node = this.doc.getIn(path, true);
    const start = isNode(node) && node.range ? this.offset + node.range[0] : 0;
    return positionAt(this.markdown, start);
  }

  report(code: EntryDiagnosticCode, field: string, path: unknown[] = [field]): void {
    this.diagnostics.push({ code, field, ...this.locate(path) });
  }

  /** Reports a value together with its text, which tells `true` from `"true"`. */
  reportValue(code: EntryDiagnosticCode, field: string, path: unknown[]): void {
    const node = this.doc.getIn(path, true);
    const source = isNode(node) && node.range
      ? this.markdown.slice(this.offset + node.range[0], this.offset + node.range[1]) : '';
    const value = /^[^\r\n]*/.exec(source)![0].trimEnd();
    this.diagnostics.push({ code, field, value, ...this.locate(path) });
  }

  text(field: string, isRequired = false): string | undefined {
    const value = this.fields[field];
    // Drafts keep unfilled fields as blank text, for example an unnamed character.
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      if (isRequired) {
        this.report('field-missing', field);
      }
      return undefined;
    }
    if (typeof value !== 'string') {
      this.report('field-invalid', field);
      return undefined;
    }
    return value.trim();
  }

  choice<T extends string>(field: string, options: readonly T[]): T | undefined {
    const value = this.text(field);
    if (value !== undefined && !options.includes(value as T)) {
      this.report('field-invalid', field);
      return undefined;
    }
    return value as T | undefined;
  }

  // Keeps the valid items of a list and reports each invalid one where it was written.
  list(field: string): ReferenceValue[] {
    return this.listAt([field], this.fields[field]);
  }

  listAt(path: unknown[], value: unknown): ReferenceValue[] {
    const field = path.filter((part) => typeof part === 'string').join('.');
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value)) {
      this.report('field-invalid', field, path);
      return [];
    }
    const items: ReferenceValue[] = [];
    value.forEach((item: unknown, index) => {
      if (typeof item !== 'string' || !item.trim()) {
        this.report('field-invalid', field, [...path, index]);
      } else {
        items.push({ id: item.trim(), ...this.locate([...path, index]) });
      }
    });
    return items;
  }

  // Projects may already use this key in their own way, so other forms are left alone.
  tags(): string[] {
    const { tags } = this.fields;
    return [...new Set((Array.isArray(tags) ? tags : [tags])
      .filter((tag) => ['string', 'number'].includes(typeof tag))
      .map((tag) => String(tag).trim()).filter(Boolean))];
  }

  single(field: string): ReferenceValue[] {
    const id = this.text(field);
    return id === undefined ? [] : [{ id, ...this.locate([field]) }];
  }
}

/** The statuses of a type. Its own ones replace those of Worldbook. */
export function listStatuses(type: Pick<EntryType, 'fields'> | undefined): readonly string[] {
  const own = type?.fields.find(({ field }) => field === 'status')?.values;
  return own?.map(String) ?? STATUSES;
}

/** Compares the author's own fields with the values that the type lists. */
function checkChoices(reader: EntryReader, type: EntryType | undefined): void {
  for (const { field, values, isMany } of type?.fields ?? []) {
    // The status is read like the one of Worldbook, which already reports other words.
    if (!values || field === 'status' || !Object.hasOwn(reader.fields, field)) {
      continue;
    }
    const value = reader.fields[field];
    const isList = Array.isArray(value);
    if (isList && !isMany) {
      if (value.length) {
        reader.reportValue('value-not-single', field, [field]);
      }
      continue;
    }
    (isList ? value : [value]).forEach((item: unknown, position) => {
      const choice = typeof item === 'string' ? item.trim() : item;
      const isFilled = choice !== undefined && choice !== null && choice !== '';
      if (isFilled && !values.some((other) => other === choice)) {
        reader.reportValue('value-unlisted', field, isList ? [field, position] : [field]);
      }
    });
  }
}

function read(markdown: string, config: ProjectConfig): EntryParseResult {
  const header = readFrontMatter(markdown);
  if (!header) {
    const isOpened = /^\uFEFF?---[ \t]*\r?(?:\n|$)/.test(markdown);
    const code = isOpened ? 'front-matter-unclosed' : 'front-matter-missing';
    return {
      ...(isOpened ? {} : { isPlain: true as const }),
      diagnostics: [{ code, line: 1, column: 1 }],
    };
  }
  const doc = parseDocument(header.source);
  const problems = [...doc.errors, ...doc.warnings];
  if (problems.length) {
    return {
      diagnostics: problems.map((problem) => ({
        code: 'yaml-syntax',
        yamlCode: problem.code,
        ...positionAt(markdown, header.offset + problem.pos[0]),
      })),
    };
  }
  let data: unknown;
  try {
    data = doc.toJS();
  } catch {
    // Unresolved anchors and alias expansion past the YAML limit fail only when converting.
    let first: number | undefined;
    let missing: number | undefined;
    visit(doc, {
      Alias(_, node) {
        first ??= node.range?.[0];
        if (node.resolve(doc) === undefined) {
          missing = node.range?.[0];
          return visit.BREAK;
        }
        return undefined;
      },
    });
    const start = header.offset + (missing ?? first ?? 0);
    return { diagnostics: [{ code: 'yaml-alias', ...positionAt(markdown, start) }] };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {
      diagnostics: [{ code: 'front-matter-not-mapping', ...positionAt(markdown, header.offset) }],
    };
  }
  const fields = data as Record<string, unknown>;
  const reader = new EntryReader(markdown, doc, header.offset, fields);
  const id = reader.text('id', true);
  if (id === undefined) {
    const isPlain = [fields.id, fields.type].every((value) =>
      value === undefined || value === null || typeof value === 'string' && !value.trim());
    return { ...(isPlain ? { isPlain } : {}), diagnostics: reader.diagnostics };
  }
  let type = reader.text('type', true);
  const typeConfig = config.types.find((candidate) => candidate.key === type);
  if (type !== undefined && !typeConfig) {
    reader.report('type-unknown', 'type');
    type = undefined;
  }
  const status = reader.choice('status', listStatuses(typeConfig));
  checkChoices(reader, typeConfig);
  const nameStatus = reader.choice('name_status', NAME_STATUSES);
  reader.text(config.nameField);
  const names = (field: string) => reader.list(field).map((item) => item.id);
  const aliases = names('aliases');
  const formerNames = names('former_names');
  const searchNames = config.searchFields.flatMap((key) => {
    const value = reader.text(key);
    return value === undefined ? [] : [{ key, value }];
  });
  const uniqueKeys = new Set(config.uniqueFields
    .filter(({ types }) => type !== undefined && types.includes(type)).map(({ field }) => field));
  const uniqueValues = [...uniqueKeys].flatMap((field) => {
    const value = fields[field];
    const text = ['string', 'number'].includes(typeof value) ? String(value).trim() : '';
    return text ? [{ field, value: text, ...reader.locate([field]) }] : [];
  });
  const keywords = names('keywords');
  const visibility = reader.choice('visibility', VISIBILITIES) ?? 'author';
  const isUseSet = ![undefined, null, ''].includes(fields.external_use as string | undefined);
  const externalUse = reader.choice('external_use', EXTERNAL_USES) ??
    (isUseSet ? 'forbidden' : 'confirm');
  const { mutual } = fields;
  if (isRelationType(typeConfig) && ![undefined, null, true, false].includes(mutual as boolean) &&
      !typeConfig!.references.some(({ field }) => field === 'mutual')) {
    reader.report('field-invalid', 'mutual');
  }
  /** Whether the project leaves the name of a field with a fixed meaning to Worldbook. */
  const isFree = (field: string) => typeConfig !== undefined && field !== config.nameField &&
    !config.searchFields.includes(field) &&
    ![...typeConfig.references, ...typeConfig.sharedValues.map(({ key }) => ({ field: key }))]
      .some((item) => item.field === field);
  let ends: MemberEnds | undefined;
  if (isFree('applies_to_members') &&
      ![undefined, null, ''].includes(fields.applies_to_members as string)) {
    if (isRelationType(typeConfig)) {
      ends = reader.choice('applies_to_members', MEMBER_ENDS);
    } else {
      reader.report('members-without-relation', 'applies_to_members');
    }
  }
  const { loop_start: loopStart } = fields;
  const canLoop = isFree('loop_start') &&
    typeConfig!.references.some(({ isStoryOrder }) => isStoryOrder);
  if (canLoop && ![undefined, null, true, false].includes(loopStart as boolean)) {
    reader.report('field-invalid', 'loop_start');
  }
  const knownBy = readKnowledge(reader);
  const attitudes = readAttitudes(reader, typeConfig);
  const sharedNumbers = readSharedNumbers(reader, typeConfig);
  const declared: ParsedReference[] = (typeConfig?.references ?? []).map(({ field, target, also, isMany }) => ({
    field,
    target,
    ...(also ? { also } : {}),
    values: isMany ? reader.list(field) : reader.single(field),
  }));
  // Fields with another meaning never hold references, whatever their text looks like.
  const known = [...RESERVED_FIELDS, config.nameField, ...config.searchFields,
    ...declared.map(({ field }) => field),
    ...(typeConfig?.attitudes.length ? ['attitudes'] : []),
    ...(typeConfig?.sharedValues ?? []).map(({ key }) => key)];
  const { references: storyReferences, ...storyFields } = readStoryFields(reader, config, type);
  const storyPaths = listStoryFields(config, type).map(({ path }) => path);
  const undeclared = listFieldIds(doc, header.source, header.offset)
    .filter(({ path }) => !known.includes(path[0]!) && !storyPaths.includes(path.join('.')) &&
      // Knowing something is not a relation, even when it is recorded for a part of the entry.
      !path.some((key) => key === 'known_by' || config.ignoredReferences.includes(key)))
    .map(({ id: value, start, path }) =>
      ({ id: value, field: path.join('.'), ...positionAt(markdown, start) }));
  const prose = maskNonProse(header.body);
  const locate = (offset: number) =>
    positionAt(markdown, markdown.length - header.body.length + offset);
  return {
    entry: {
      id,
      idPosition: reader.locate(['id']),
      type,
      status,
      name: getEntryName(id, fields, config.nameField),
      nameStatus,
      aliases,
      formerNames,
      searchNames,
      uniqueValues,
      keywords,
      tags: reader.tags(),
      visibility,
      externalUse,
      knownBy,
      attitudes,
      sharedNumbers,
      ...(ends ? { appliesToMembers: { ends, ...reader.locate(['applies_to_members']) } } : {}),
      ...(canLoop && loopStart === true ? { loopStart: reader.locate(['loop_start']) } : {}),
      summary: reader.text('summary'),
      summaryShort: reader.text('summary_short'),
      summaryHash: reader.text('summary_hash'),
      references: [...declared, ...storyReferences],
      ...storyFields,
      undeclared,
      links: findWikilinks(header.body).map(({ id: linked, start, section }) => ({
        id: linked,
        ...locate(start),
        ...(prose[start] === ' ' ? { isInactive: true as const } : {}),
        ...(section ? { section: { text: section.text, ...locate(section.start) } } : {}),
      })),
      headings: findHeadings(header.body).map(({ text, start }) => ({ text, ...locate(start) })),
      fields,
      frontMatter: header.source,
      body: header.body,
      bodyLine: locate(0).line,
    },
    diagnostics: reader.diagnostics,
  };
}

/**
 * Reads an entry's front matter with the project's field mapping. It never throws, so one damaged
 * file cannot stop the caller from reading the others.
 */
export function parseEntry(markdown: string, config: ProjectConfig): EntryParseResult {
  try {
    return read(markdown, config);
  } catch {
    return { diagnostics: [{ code: 'parse-failed', line: 1, column: 1 }] };
  }
}
