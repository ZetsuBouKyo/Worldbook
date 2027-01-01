import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findDeclaredTargets, findRelatedEntries } from '../core/related-entries';
import { findWikilinks } from '../core/wikilinks';
import type { SceneFocus } from './scene-focus';
import type { ContextTask } from './task';
import { getSettings } from './task';

export type ReasonKind =
  | 'required' | 'pinned' | 'position' | 'viewpoint' | 'current'
  | 'name' | 'alias' | 'keyword' | 'reference' | 'link' | 'backlink' | 'scene';

export interface Reason {
  kind: ReasonKind;
  /** Words found in the scanned text. */
  term?: string;
  field?: string;
  /** Entry whose relation led here. */
  from?: IndexedEntry;
  /** The relation comes from a field that the configuration does not declare. */
  isUndeclared?: true;
}

export interface Candidate {
  entry: IndexedEntry;
  reasons: Reason[];
  /** 0 for starting entries, 1 for their direct relations, more for indirect ones. */
  distance: number;
  /** Entries between a starting entry and this one, nearest to the start first. */
  via: IndexedEntry[];
  /** Several entries share the matched name, so none of them is certain. */
  isAmbiguous: boolean;
}

export interface ScanInput {
  /** Selected words, or the paragraph at the cursor. */
  text: string;
  /** Path of the entry being edited, if it is one. */
  currentPath?: string;
}

/** The author chose these entries, or is writing them. */
const PICKED: readonly ReasonKind[] = ['required', 'pinned', 'position', 'viewpoint', 'current'];

// One character, such as 雪 or 王, is part of too many other words to count as a mention.
const MIN_TERM_LENGTH = 2;

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[a-z0-9_]/.test(character);
}

interface Term {
  entry: IndexedEntry;
  kind: 'name' | 'alias' | 'keyword';
  term: string;
  key: string;
}

/** Entries of types with `context: false` only take part when the author picks them. */
function createTypeCheck({ config }: ProjectIndex): (entry: IndexedEntry) => boolean {
  const hidden = new Set(
    config.types.filter(({ isInContext }) => !isInContext).map(({ key }) => key));
  return ({ type }) => !hidden.has(type ?? '');
}

function listTerms(index: ProjectIndex): Term[] {
  return index.entries.filter(createTypeCheck(index)).flatMap((entry) => [
    ...(entry.name === entry.id ? [] : [['name', entry.name] as const]),
    ...entry.aliases.map((term) => ['alias', term] as const),
    ...entry.keywords.map((term) => ['keyword', term] as const),
  ].map(([kind, term]) => ({ entry, kind, term, key: normalize(term).trim() })))
    .filter(({ key }) => [...key].length >= MIN_TERM_LENGTH);
}

/** Finds names, aliases and keywords. A longer term hides shorter ones inside it. */
function findMentions(index: ProjectIndex, text: string): Term[] {
  const source = normalize(text);
  const terms = new Map<string, Term[]>();
  for (const term of listTerms(index)) {
    terms.set(term.key, [...(terms.get(term.key) ?? []), term]);
  }
  const taken: [number, number][] = [];
  const found: Term[] = [];
  const keys = [...terms.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  for (const key of keys) {
    let isFound = false;
    for (let at = source.indexOf(key); at !== -1; at = source.indexOf(key, at + 1)) {
      const end = at + key.length;
      const isInsideWord = isWordCharacter(key[0]) && isWordCharacter(source[at - 1]) ||
        isWordCharacter(key.at(-1)) && isWordCharacter(source[end]);
      if (!isInsideWord && !taken.some(([from, to]) => at < to && end > from)) {
        taken.push([at, end]);
        isFound = true;
      }
    }
    if (isFound) {
      found.push(...terms.get(key)!);
    }
  }
  return found;
}

/** The paragraph around an offset, used when nothing is selected. */
export function getParagraphAt(text: string, offset: number): string {
  const before = text.slice(0, offset).split(/\r?\n[ \t]*\r?\n/).at(-1)!;
  const after = text.slice(offset).split(/\r?\n[ \t]*\r?\n/)[0]!;
  return (before + after).trim();
}

/** A name can be a common word, so the author may not have meant the entry. */
function isNameOnly({ reasons }: Candidate): boolean {
  return reasons.every(({ kind }) => kind === 'name' || kind === 'alias');
}

export function collectCandidates(
  index: ProjectIndex,
  task: ContextTask,
  scan: ScanInput,
  canExpand: (entry: IndexedEntry) => boolean,
  focus?: SceneFocus,
): Candidate[] {
  const settings = getSettings(task, index.config);
  const text = settings.matchText ? scan.text : '';
  const candidates = new Map<string, Candidate>();
  const isInContext = createTypeCheck(index);
  const add = (
    entry: IndexedEntry, reason: Reason, distance: number, isAmbiguous = false,
    via: IndexedEntry[] = [],
  ) => {
    if (!isInContext(entry) && !PICKED.includes(reason.kind)) {
      return;
    }
    const known = candidates.get(entry.path);
    if (known) {
      known.reasons.push(reason);
      known.distance = Math.min(known.distance, distance);
      known.isAmbiguous &&= isAmbiguous;
    } else {
      candidates.set(entry.path, { entry, reasons: [reason], distance, via, isAmbiguous });
    }
  };
  const addId = (id: string | undefined, kind: ReasonKind) => {
    const matches = id === undefined ? [] : resolveId(index, { id });
    matches.forEach((entry) => add(entry, { kind }, 0, matches.length > 1));
  };
  task.required.forEach((id) => addId(id, 'required'));
  task.pinned.forEach((id) => addId(id, 'pinned'));
  addId(task.position, 'position');
  addId(task.viewpoint, 'viewpoint');
  const current = index.entries.find(({ path }) => path === scan.currentPath);
  if (current) {
    add(current, { kind: 'current' }, 0);
  }
  new Set(findWikilinks(text).map(({ id }) => id)).forEach((id) => addId(id, 'link'));
  const mentions = findMentions(index, text);
  for (const { entry, kind, term, key } of mentions) {
    // Entries may share a keyword on purpose, but a shared name does not say who is meant.
    const isShared = kind !== 'keyword' && mentions.some((other) =>
      other.key === key && other.kind !== 'keyword' && other.entry.path !== entry.path);
    add(entry, { kind, term }, 0, isShared);
  }

  // Every entry is expanded at most once, so relations that form a circle still end.
  const expanded = new Set<string>();
  for (let distance = 1; distance <= settings.depth; distance++) {
    // Checked before the layer is added, because it can give these entries further reasons.
    const starts = [...candidates.values()].filter(({ entry, isAmbiguous }) =>
      !expanded.has(entry.path) && !isAmbiguous && canExpand(entry))
      .map((candidate) => ({ ...candidate, isNameOnly: isNameOnly(candidate) }));
    if (!starts.length) {
      break;
    }
    for (const { entry: from, via, isNameOnly: isWeak } of starts) {
      expanded.add(from.path);
      if (distance === 1) {
        for (const { entry, kind, field, isUndeclared } of findRelatedEntries(index, from)) {
          if (!isWeak || kind !== 'backlink') {
            add(entry, { kind, field, from, ...(isUndeclared ? { isUndeclared } : {}) }, distance);
          }
        }
        continue;
      }
      // Further out, only declared fields count. Asking who refers to a country, for example,
      // would bring in everyone who lives there.
      for (const { entry, kind, field } of findDeclaredTargets(index, from)) {
        // A nearer entry keeps its own reasons, so a longer way never raises its priority.
        if ((candidates.get(entry.path)?.distance ?? distance) === distance) {
          add(entry, { kind, field, from }, distance, false, [...via, from]);
        }
      }
    }
    if (distance === 1 && focus) {
      // These can be missing above, because the chapter itself does not have to name them.
      const { chapter, cast, relations } = focus;
      for (const entry of [...[...cast.values()].map((member) => member.entry),
        ...relations.values()]) {
        if (!candidates.has(entry.path)) {
          add(entry, { kind: 'scene', from: chapter }, distance);
        }
      }
    }
  }
  return [...candidates.values()];
}
