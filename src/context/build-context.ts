import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { hashBody } from '../core/summary-hash';
import { getAwareness } from '../narrative/knowledge';
import { isRevealedLater } from '../narrative/scenes';
import { createTimeline } from '../narrative/story-position';
import type { EntryTime } from '../narrative/story-position';
import { getShareableText, toPlainLinks } from './entry-text';
import { collectCandidates } from './scan';
import type { Candidate, ScanInput } from './scan';
import { getSettings, MODES, SECTIONS } from './task';
import type { ContextTask, Section } from './task';
import { estimateTokens } from './tokens';

/** P0 must be included; higher numbers give way first when space runs out. */
export type Priority = 0 | 1 | 2 | 3 | 4;

export type OmissionCause =
  | 'external-forbidden' | 'deprecated' | 'not-known' | 'knowledge-unrecorded' | 'not-yet'
  | 'excluded' | 'candidate-limit' | 'over-budget';

export type Notice =
  | 'unsettled' | 'ambiguous-name' | 'confirm-external' | 'knowledge-unrecorded'
  | 'summary-stale' | 'summary-unconfirmed' | 'summary-missing' | 'mentions-forbidden'
  | 'revealed-later' | 'mentions-future';

export interface ContextItem extends Candidate {
  priority: Priority;
  section: Section;
  detail: 'full' | 'summary';
  text: string;
  tokens: number;
  notices: Notice[];
  /** When it happens, seen from the story position. Missing without a usable position. */
  when?: EntryTime;
}

export interface OmittedEntry extends Candidate {
  priority: Priority;
  cause: OmissionCause;
}

/** Problems that keep the background from being complete. They stop the handoff. */
export type Blocker =
  | { code: 'required-blocked'; entry: IndexedEntry; cause: OmissionCause }
  | { code: 'required-over-budget'; missing: number }
  | { code: 'instruction-mentions-forbidden'; entry: IndexedEntry }
  | { code: 'id-missing'; id: string };

export interface ContextResult {
  /** In output order. */
  items: ContextItem[];
  omitted: OmittedEntry[];
  blockers: Blocker[];
  tokens: { background: number; available: number; instruction: number };
  /** Images whose cost depends on the receiving model and is not part of any total. */
  imagesOfUnknownCost: number;
}

const TYPE_SECTIONS: Readonly<Record<string, Section>> = {
  country: 'world', event: 'time', chapter: 'time', storyline: 'time',
  character: 'people', relationship: 'people', organization: 'people',
};

function isHandPicked({ reasons }: Candidate): boolean {
  return reasons.some(({ kind }) =>
    ['required', 'pinned', 'position', 'viewpoint', 'current'].includes(kind));
}

/** Whether the viewpoint character knows the entry. Undefined without one, or for themselves. */
function getViewpointAwareness(
  index: ProjectIndex, entry: IndexedEntry, { viewpoint }: ContextTask,
): ReturnType<typeof getAwareness> | undefined {
  return viewpoint === undefined || viewpoint === entry.id
    ? undefined
    : getAwareness(index, entry, viewpoint);
}

/** Checks the limits that no pin can lift, then the author's own exclusions. */
function findCause(
  index: ProjectIndex, candidate: Candidate, task: ContextTask, when?: EntryTime,
): OmissionCause | undefined {
  const { entry } = candidate;
  if (entry.externalUse === 'forbidden') {
    return 'external-forbidden';
  }
  if (entry.status === 'deprecated') {
    return 'deprecated';
  }
  const awareness = getViewpointAwareness(index, entry, task);
  if (awareness) {
    if (awareness === 'unknown') {
      return 'not-known';
    }
    // Nobody can know the future. Only the author's own choice adds it, as a limit.
    if (when?.time === 'future' && !task.excluded.includes(entry.id) &&
        !candidate.reasons.some(({ kind }) => kind === 'required' || kind === 'pinned')) {
      return 'not-yet';
    }
    // Nothing says that the character knows this, so only the author can add it.
    if (awareness === 'unrecorded' && !isHandPicked(candidate) &&
        !task.excluded.includes(entry.id)) {
      return 'knowledge-unrecorded';
    }
  }
  return task.excluded.includes(entry.id) ? 'excluded' : undefined;
}

/** Whether nothing but undeclared fields led to the entry. Such entries give way first. */
function isUndeclaredOnly({ reasons }: Candidate): boolean {
  return reasons.every(({ isUndeclared }) => isUndeclared);
}

function getPriority(candidate: Candidate, task: ContextTask): Priority {
  const { entry, reasons, distance, isAmbiguous } = candidate;
  const has = (...kinds: string[]) => reasons.some(({ kind }) => kinds.includes(kind));
  if (has('required')) {
    return 0;
  }
  if (isHandPicked(candidate)) {
    return 1;
  }
  if (entry.status === 'idea') {
    return 4;
  }
  if (isAmbiguous || isUndeclaredOnly(candidate) || distance > 1) {
    return 3;
  }
  if (entry.type && MODES[task.mode].coreTypes.includes(entry.type)) {
    return 1;
  }
  return distance === 0 || has('reference', 'link') ? 2 : 3;
}

function comparePriority(
  a: { priority: Priority } & Candidate,
  b: { priority: Priority } & Candidate,
): number {
  return a.priority - b.priority ||
    Number(isUndeclaredOnly(a)) - Number(isUndeclaredOnly(b)) || a.distance - b.distance ||
    b.reasons.length - a.reasons.length ||
    (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0) ||
    (a.entry.path < b.entry.path ? -1 : 1);
}

function render(entry: IndexedEntry, text: string): string {
  return '### ' + entry.name.replace(/\s+/g, ' ') + (text ? '\n\n' + text : '');
}

interface Version {
  detail: 'full' | 'summary';
  text: string;
  tokens: number;
  notices: Notice[];
}

/** Lists the usable versions, best first. Text is never cut to make it fit. */
function listVersions(entry: IndexedEntry, index: ProjectIndex, wantsSummary: boolean): Version[] {
  const make = (detail: Version['detail'], text: string, notices: Notice[]): Version => {
    const output = render(entry, text);
    return { detail, text: output, tokens: estimateTokens(output), notices };
  };
  const full = make('full', getShareableText(entry, index), []);
  const texts = [entry.summary, entry.summaryShort].filter((text) => text !== undefined);
  const notices: Notice[] = entry.summaryHash === undefined
    ? ['summary-unconfirmed']
    : entry.summaryHash === hashBody(entry.body) ? [] : ['summary-stale'];
  const summaries = texts.map((text) => make('summary', toPlainLinks(text, index), notices));
  if (wantsSummary) {
    return summaries.length ? summaries : [{ ...full, notices: ['summary-missing'] }];
  }
  // Only a summary confirmed for the present text may replace it without asking.
  return notices.length ? [full] : [full, ...summaries];
}

/** Prepares the names once, because a long story can have thousands of later entries. */
function createNameFinder(entries: readonly IndexedEntry[]): (text: string) => boolean {
  const terms = [...new Set(entries.flatMap((entry) =>
    [entry.id, entry.name, ...entry.aliases, ...entry.formerNames,
      ...entry.searchNames.map(({ value }) => value)])
    .map((term) => term.normalize('NFKC').toLowerCase().trim()))]
    .filter((term) => [...term].length > 1);
  return (text) => {
    const source = text.normalize('NFKC').toLowerCase();
    return terms.some((term) => source.includes(term));
  };
}

/** The chapter at the story position, or else the one being written. */
function findChapter(
  index: ProjectIndex, { position }: ContextTask, { currentPath }: ScanInput,
): IndexedEntry | undefined {
  const chosen = position === undefined ? [] : resolveId(index, { id: position });
  return (chosen.length === 1 ? chosen : index.entries.filter(({ path }) => path === currentPath))
    .find(({ story }) => story);
}

/** Selects background for one task. The same input always gives the same result. */
export function buildContext(
  index: ProjectIndex,
  task: ContextTask,
  scan: ScanInput,
  replyFormat = '',
): ContextResult {
  const settings = getSettings(task, index.config);
  const blockers: Blocker[] = [];
  const omitted: OmittedEntry[] = [];
  const chosen = [...task.required, ...task.pinned, task.position, task.viewpoint];
  for (const id of new Set(chosen)) {
    if (id !== undefined && !index.entriesById.has(id)) {
      blockers.push({ code: 'id-missing', id });
    }
  }
  const position = task.position === undefined ? [] : resolveId(index, { id: task.position });
  const getTime = position.length === 1
    ? createTimeline(index, position[0]!, task.positionSide)
    : undefined;
  // What the future or a secret leads to would hint at it. The position itself is where to start.
  const candidates = collectCandidates(index, task, scan, (entry) =>
    entry.externalUse !== 'forbidden' && entry.status !== 'deprecated' &&
    !task.excluded.includes(entry.id) && getViewpointAwareness(index, entry, task) !== 'unknown' &&
    (entry.id === task.position || getTime?.(entry).time !== 'future'))
    .map((candidate) => ({ ...candidate, priority: getPriority(candidate, task) }))
    .sort(comparePriority);

  const allowed: typeof candidates = [];
  let automatic = 0;
  for (const candidate of candidates) {
    let cause = findCause(index, candidate, task, getTime?.(candidate.entry));
    if (!cause && !isHandPicked(candidate) && ++automatic > settings.candidateLimit) {
      cause = 'candidate-limit';
    }
    if (!cause) {
      allowed.push(candidate);
      continue;
    }
    omitted.push({ ...candidate, cause });
    if (candidate.priority === 0) {
      blockers.push({ code: 'required-blocked', entry: candidate.entry, cause });
    }
  }

  const instructions = [task.instruction, ...Object.values(task.limits ?? {}), replyFormat]
    .filter(Boolean).join('\n');
  const instruction = estimateTokens(instructions);
  const available = Math.min(settings.backgroundLimit, task.capacity
    ? task.capacity.total - task.capacity.reserved - instruction
    : Infinity);
  const forbidden = index.entries.filter(({ externalUse }) => externalUse === 'forbidden');
  for (const entry of forbidden) {
    if (createNameFinder([entry])(instructions)) {
      blockers.push({ code: 'instruction-mentions-forbidden', entry });
    }
  }

  const mentionsForbidden = createNameFinder(forbidden);
  const mentionsFuture = createNameFinder(getTime
    ? index.entries.filter((entry) => getTime(entry).time === 'future')
    : []);

  const chapter = findChapter(index, task, scan);
  const items: ContextItem[] = [];
  let background = 0;
  for (const candidate of allowed) {
    const { entry, priority } = candidate;
    const versions = listVersions(entry, index, task.summarized.includes(entry.id));
    // Required text is kept whole even when it does not fit; the shortage is reported below.
    const version = versions.find(({ tokens }) => background + tokens <= available) ??
      (priority === 0 ? versions[0] : undefined);
    if (!version) {
      omitted.push({ ...candidate, cause: 'over-budget' });
      continue;
    }
    background += version.tokens;
    const notices = [...version.notices];
    if (entry.status !== 'spec') {
      notices.push('unsettled');
    }
    if (candidate.isAmbiguous) {
      notices.push('ambiguous-name');
    }
    if (entry.externalUse === 'confirm') {
      notices.push('confirm-external');
    }
    if (getViewpointAwareness(index, entry, task) === 'unrecorded') {
      notices.push('knowledge-unrecorded');
    }
    if (mentionsForbidden(version.text)) {
      notices.push('mentions-forbidden');
    }
    const when = getTime?.(entry);
    if (when && when.time !== 'future' && mentionsFuture(version.text)) {
      notices.push('mentions-future');
    }
    // The author may need it to prepare the reveal, so it is never left out for this.
    if (chapter && isRevealedLater(index, entry, chapter)) {
      notices.push('revealed-later');
    }
    items.push({
      ...candidate, ...version, notices, section: TYPE_SECTIONS[entry.type ?? ''] ?? 'other',
      ...(when ? { when } : {}),
    });
  }
  if (background > available || available < 0) {
    blockers.push({ code: 'required-over-budget', missing: background - available });
  }

  // Sorting for output comes last, so it cannot change what was kept.
  const order = [...new Set([...task.sectionOrder, ...SECTIONS])];
  const isFuture = ({ when }: ContextItem) => Number(when?.time === 'future');
  items.sort((a, b) => isFuture(a) - isFuture(b) ||
    order.indexOf(a.section) - order.indexOf(b.section) ||
    comparePriority(a, b));
  return {
    items,
    omitted,
    blockers,
    tokens: { background, available, instruction },
    imagesOfUnknownCost: task.attachments.length,
  };
}
