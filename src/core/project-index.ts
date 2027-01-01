import { isGeneratedId } from './entry';
import { parseEntry } from './entry-parser';
import type {
  EntryDiagnostic, EntryParseResult, ParsedEntry, SourcePosition, UndeclaredValue, UniqueValue,
} from './entry-parser';
import { findSection } from './headings';
import { listRecordIds } from './knowledge-fields';
import { acceptsType } from './project-config';
import type { ProjectConfig } from './project-config';
import type { QueryItem } from './query-page';
import { isLinkableId } from './wikilinks';

export interface EntrySource {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  /** Undefined when the file exists but could not be read. */
  text?: string;
}

/** The parsed form of one file. It depends on no other file, so it can be reused on updates. */
export interface EntryFile extends EntryParseResult {
  path: string;
  /** Left out of the index and of the problems, as `ignore_plain_files` asks. */
  isIgnored?: true;
}

export interface IndexedEntry extends ParsedEntry {
  path: string;
}

export type ProjectDiagnosticCode =
  | EntryDiagnostic['code']
  | 'duplicate-id'
  /** Another entry has the same value in a field listed in `unique_fields`. */
  | 'field-repeated'
  | 'reference-missing'
  | 'reference-type-mismatch'
  /** A scene names a heading that the text does not have, or has more than once. */
  | 'scene-heading-missing'
  | 'scene-heading-repeated'
  /** The text shows the scenes in another order than the list. */
  | 'scene-order-differs'
  /** Checks of the whole story, which narrative/story-check.ts adds. */
  | 'story-order-cycle'
  /** A group belongs to itself, directly or through other groups. */
  | 'group-cycle'
  | 'validity-reversed'
  /** `applies_to_members` names an end that is no group. */
  | 'members-without-group'
  /** A relation that records a membership does not lead to a group. */
  | 'membership-without-group'
  /** The author marked a start, but no circle leads through it. */
  | 'loop-start-unused'
  /** Fewer than two entries exclude each other. */
  | 'branches-too-few'
  /** An entry excludes another one that comes after it in the same branch. */
  | 'branches-in-line'
  /** Two relations of the same characters record the same shared number. */
  | 'shared-number-repeated'
  | 'unlock-cycle'
  | 'requirement-unpresented'
  | 'requirement-uncertain'
  | 'clue-scene-missing'
  | 'storyline-unresolved'
  | 'storyline-unplanted'
  | 'storyline-early'
  /** An ID in an undeclared field, with the prefix of a type but without an entry. */
  | 'field-id-unresolved'
  /** A link to a generated ID, which only fits a lost entry or a typing error. */
  | 'link-missing'
  /** A link to any other text, which may stand for an entry that is not written yet. */
  | 'link-unresolved'
  /** A link to an entry that exists, naming a heading that it does not have. */
  | 'section-missing'
  /** An ID that works in fields, but contains characters of the link syntax. */
  | 'id-not-linkable';

export interface ProjectDiagnostic extends Omit<EntryDiagnostic, 'code'> {
  code: ProjectDiagnosticCode;
  /** ID that is duplicated or cannot be resolved. */
  id?: string;
  /** Value that other entries use as well. */
  value?: string;
  /** Heading that was not found. The position points to it instead of the ID. */
  section?: string;
  /** Names of the entries that the message talks about, in order. */
  names?: string[];
  /** Entry type required by the reference field. */
  target?: string;
  /** Further types that the field accepts. */
  also?: readonly string[];
  /** Other places that belong to the problem, such as entries using the same ID. */
  related?: (SourcePosition & { path: string })[];
}

export interface FileProblem {
  path: string;
  diagnostics: ProjectDiagnostic[];
}

export interface ProjectIndex {
  /** Identifies the workspace root. Copied projects can share a project ID but not a root. */
  root: string;
  projectId: string;
  config: ProjectConfig;
  entries: readonly IndexedEntry[];
  /** Every entry using an ID. More than one means a duplicate, which is never resolved here. */
  entriesById: ReadonlyMap<string, readonly IndexedEntry[]>;
  /** Files that are no entries. Only queries may use them. */
  pages: readonly QueryItem[];
  /** Files with problems of their own or in relation to the rest of the project. */
  problems: readonly FileProblem[];
}

/** The file name without its extension, which is the ID of entries that this tool creates. */
function getFileId(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

export function parseEntryFile({ path, text }: EntrySource, config: ProjectConfig): EntryFile {
  if (text === undefined) {
    return { path, diagnostics: [{ code: 'file-unreadable', line: 1, column: 1 }] };
  }
  const result = parseEntry(text, config);
  // A file named after a generated ID was an entry once, so losing its fields is a mistake.
  return config.ignoresPlainFiles && result.isPlain && !isGeneratedId(getFileId(path))
    ? { path, isIgnored: true, diagnostics: [] }
    : { path, ...result };
}

/** Lists the IDs of undeclared fields that count as references, because an entry uses them. */
export function listUndeclaredReferences(
  index: Pick<ProjectIndex, 'entriesById'>,
  entry: ParsedEntry,
): UndeclaredValue[] {
  return entry.undeclared.filter(({ id }) => index.entriesById.has(id));
}

/** Compares the list of scenes with the headings of the text. The list stays right. */
function checkScenes({ story, headings }: IndexedEntry): ProjectDiagnostic[] {
  const diagnostics: ProjectDiagnostic[] = [];
  const key = (text: string) => text.trim().toLowerCase();
  const seen = new Set<string>();
  let last = -1;
  let isOrdered = true;
  for (const { heading } of story?.scenes ?? []) {
    if (!heading) {
      continue;
    }
    const { text: section, line, column } = heading;
    const report = (code: ProjectDiagnosticCode) =>
      diagnostics.push({ code, field: 'scenes', section, line, column });
    const matches = headings.flatMap(({ text }, position) =>
      key(text) === key(section) ? [position] : []);
    if (!matches.length) {
      report('scene-heading-missing');
    } else if (matches.length > 1 || seen.has(key(section))) {
      report('scene-heading-repeated');
    } else if (matches[0]! < last && isOrdered) {
      // The first scene out of place is enough. Every later one would only repeat it.
      isOrdered = false;
      report('scene-order-differs');
    }
    last = Math.max(last, matches[0] ?? last);
    seen.add(key(section));
  }
  return diagnostics;
}

function checkRelations(
  entry: IndexedEntry,
  config: ProjectConfig,
  entriesById: ProjectIndex['entriesById'],
  unidentified: ReadonlySet<string>,
): ProjectDiagnostic[] {
  const diagnostics: ProjectDiagnostic[] = [];
  const others = entriesById.get(entry.id)!.filter((other) => other !== entry);
  if (others.length) {
    diagnostics.push({
      code: 'duplicate-id',
      field: 'id',
      id: entry.id,
      ...entry.idPosition,
      related: others.map(({ path, idPosition }) => ({ path, ...idPosition })),
    });
  }
  if (!isLinkableId(entry.id)) {
    diagnostics.push({ code: 'id-not-linkable', field: 'id', id: entry.id, ...entry.idPosition });
  }
  for (const { field, target, also, values, isText } of entry.references) {
    for (const { id, line, column } of values) {
      const matches = entriesById.get(id);
      if (!matches) {
        // A damaged file named after the ID reports its own problem; do not repeat it here.
        if (!unidentified.has(id) && (!isText || isGeneratedId(id))) {
          diagnostics.push({ code: 'reference-missing', field, id, target, line, column });
        }
      } else if (target && matches.every(({ type }) =>
        type !== undefined && !acceptsType({ target, also }, type))) {
        diagnostics.push({
          code: 'reference-type-mismatch', field, id, target, ...(also ? { also } : {}), line, column,
        });
      }
    }
  }
  for (const { id, line, column } of entry.knownBy ?? []) {
    if (!entriesById.has(id) && !unidentified.has(id)) {
      diagnostics.push({ code: 'reference-missing', field: 'known_by', id, line, column });
    }
  }
  for (const problem of listRecordIds(entry, config)) {
    const { id, target } = problem;
    const matches = entriesById.get(id);
    if (!matches) {
      if (!unidentified.has(id)) {
        diagnostics.push({ code: 'reference-missing', ...problem });
      }
    } else if (target && matches.every(({ type }) => type !== undefined && type !== target)) {
      diagnostics.push({ code: 'reference-type-mismatch', ...problem });
    }
  }
  for (const { id, field, line, column } of entry.undeclared) {
    // Other text can have the same form, so only the prefix of a type suggests a lost entry.
    if (!entriesById.has(id) && !unidentified.has(id) &&
        config.types.some(({ prefix }) => id.slice(0, id.lastIndexOf('_')) === prefix)) {
      diagnostics.push({ code: 'field-id-unresolved', field, id, line, column });
    }
  }
  for (const { id, line, column, isInactive, section } of entry.links) {
    if (isInactive) {
      continue;
    }
    const matches = entriesById.get(id);
    if (!matches) {
      if (!unidentified.has(id)) {
        const code = isGeneratedId(id) ? 'link-missing' : 'link-unresolved';
        diagnostics.push({ code, id, line, column });
      }
    } else if (section && !matches.some(({ headings }) => findSection(headings, section.text))) {
      diagnostics.push({
        code: 'section-missing', id, section: section.text,
        line: section.line, column: section.column,
      });
    }
  }
  diagnostics.push(...checkScenes(entry));
  return diagnostics;
}

/** Finds equal values of `unique_fields`. File names on Windows ignore case, so this does too. */
function findRepeatedValues(
  entries: readonly IndexedEntry[],
  config: ProjectConfig,
): Map<IndexedEntry, ProjectDiagnostic[]> {
  // Rules may overlap, so collect the other entries before reporting each field once.
  const found = new Map<IndexedEntry, Map<UniqueValue, Set<IndexedEntry>>>();
  for (const { field, types } of config.uniqueFields) {
    const groups = new Map<string, { entry: IndexedEntry; unique: UniqueValue }[]>();
    for (const entry of entries) {
      const unique = entry.type !== undefined && types.includes(entry.type)
        ? entry.uniqueValues.find((candidate) => candidate.field === field)
        : undefined;
      if (unique) {
        const key = unique.value.toLowerCase();
        const group = groups.get(key);
        if (group) {
          group.push({ entry, unique });
        } else {
          groups.set(key, [{ entry, unique }]);
        }
      }
    }
    for (const group of groups.values()) {
      for (const { entry, unique } of group) {
        for (const { entry: other } of group) {
          // A copied file already reports its ID.
          if (other.id !== entry.id) {
            const values = found.get(entry) ?? new Map<UniqueValue, Set<IndexedEntry>>();
            found.set(entry, values);
            values.set(unique, (values.get(unique) ?? new Set()).add(other));
          }
        }
      }
    }
  }
  return new Map([...found].map(([entry, values]) => [entry, [...values].map(
    ([{ field, value, line, column }, others]) => ({
      code: 'field-repeated' as const, field, value, line, column,
      names: [...others].map(({ name }) => name),
      related: [...others].map(({ path, uniqueValues }) => {
        const place = uniqueValues.find((candidate) => candidate.field === field)!;
        return { path, line: place.line, column: place.column };
      }),
    }))]));
}

export function buildProjectIndex(
  root: string,
  config: ProjectConfig,
  files: Iterable<EntryFile>,
  pages: Iterable<QueryItem> = [],
): ProjectIndex {
  const entries: IndexedEntry[] = [];
  const entriesById = new Map<string, IndexedEntry[]>();
  const unidentified = new Set<string>();
  // Directory listing order varies by file system, so sort without depending on the locale.
  const sorted = [...files].filter(({ isIgnored }) => !isIgnored)
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const indexed = sorted.map((file) => {
    if (!file.entry) {
      unidentified.add(getFileId(file.path));
      return { file };
    }
    const entry = { ...file.entry, path: file.path };
    entries.push(entry);
    const matches = entriesById.get(entry.id);
    if (matches) {
      matches.push(entry);
    } else {
      entriesById.set(entry.id, [entry]);
    }
    return { file, entry };
  });
  const repeated = findRepeatedValues(entries, config);
  const problems: FileProblem[] = [];
  for (const { file, entry } of indexed) {
    const related = entry ? checkRelations(entry, config, entriesById, unidentified) : [];
    const diagnostics = [
      ...file.diagnostics, ...related, ...(entry && repeated.get(entry) || []),
    ];
    if (diagnostics.length) {
      problems.push({ path: file.path, diagnostics });
    }
  }
  return {
    root, projectId: config.projectId, config, entries, entriesById, pages: [...pages], problems,
  };
}
