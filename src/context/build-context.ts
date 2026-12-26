import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { hashBody } from '../core/summary-hash';
import {
  findEnds, getNature, getRelationState, isOutOfForce,
} from '../narrative/relation-state';
import type { RelationEnds } from '../narrative/relation-state';
import { sortByStart } from '../narrative/relations';
import { getAwareness } from '../narrative/knowledge';
import type { Awareness, Knowledge } from '../narrative/knowledge';
import { getAttitudes, getSharedNumbers } from '../narrative/numbers';
import { createInheritance } from '../narrative/inherited';
import { isRevealedLater } from '../narrative/scenes';
import { createTimeline, isAhead } from '../narrative/story-position';
import type { EntryTime, Timeline } from '../narrative/story-position';
import { getShareableText, toPlainLinks } from './entry-text';
import { describeKnowledge } from './knowledge-text';
import { describeAttitude, describeNumbers } from './number-text';
import { describeRelation, describeStance } from './relation-text';
import { collectCandidates } from './scan';
import type { Candidate, ScanInput } from './scan';
import { compareFocus, findChapter, findSceneFocus, isInFocus } from './scene-focus';
import type { SceneFocus } from './scene-focus';
import { findMode, getSettings, SECTIONS } from './task';
import type { ContextTask, Section } from './task';
import { estimateTokens } from './tokens';

/** P0 must be included; higher numbers give way first when space runs out. */
export type Priority = 0 | 1 | 2 | 3 | 4;

export type OmissionCause =
  | 'external-forbidden' | 'deprecated' | 'not-known' | 'knowledge-unrecorded' | 'not-yet'
  | 'learned-later' | 'knowledge-undecided' | 'other-branch'
  | 'excluded' | 'candidate-limit' | 'over-budget';

export type Notice =
  | 'unsettled' | 'ambiguous-name' | 'confirm-external' | 'knowledge-unrecorded'
  | 'summary-stale' | 'summary-unconfirmed' | 'summary-missing' | 'mentions-forbidden'
  | 'revealed-later' | 'mentions-future' | 'knowledge-undecided' | 'learning-unrecorded'
  | 'belief-names-entry' | 'mentions-unknown';

export interface ContextItem extends Candidate {
  priority: Priority;
  section: Section;
  detail: 'full' | 'summary';
  text: string;
  tokens: number;
  notices: Notice[];
  /** Direction, kind and state, for an entry that relates two others. */
  relation?: string;
  /** What a character makes of others, one line for each of them. */
  attitudes?: string[];
  /** Relations of its groups that apply to it as well, one line for each of them. */
  inherited?: string[];
  /** How well the viewpoint character knows it, when that is worth telling. */
  recall?: string;
  /** When it happens, seen from the story position. Missing without a usable position. */
  when?: EntryTime;
}

/** What the viewpoint character believes. The name and text of the entry are never handed over. */
export interface ContextBelief extends Candidate {
  priority: Priority;
  knowledge: Knowledge;
  /** The line as it is handed over. */
  belief: string;
  tokens: number;
  notices: Notice[];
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
  /** In output order, after the items. Empty without a viewpoint character. */
  beliefs: ContextBelief[];
  omitted: OmittedEntry[];
  blockers: Blocker[];
  tokens: { background: number; available: number; instruction: number };
  /** What the project asks for in this mode, handed over before the author's own instructions. */
  modeInstruction?: string;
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

/** What the viewpoint character knows. Undefined without one, or for the character's own entry. */
type GetAwareness = (entry: IndexedEntry) => Awareness | undefined;

function createAwareness(
  index: ProjectIndex, { viewpoint }: ContextTask, getTime?: Timeline,
): GetAwareness {
  const known = new Map<IndexedEntry, Awareness>();
  return (entry) => {
    if (viewpoint === undefined || viewpoint === entry.id) {
      return undefined;
    }
    const awareness = known.get(entry) ?? getAwareness(index, entry, viewpoint, getTime);
    known.set(entry, awareness);
    return awareness;
  };
}

/** The strength decides what gives way first among entries of one priority. */
function getStrength(awareness: Awareness | undefined): number {
  return awareness?.knowledge?.strength ?? 100;
}

function isPinned({ reasons }: Candidate): boolean {
  return reasons.some(({ kind }) => kind === 'required' || kind === 'pinned');
}

/** Checks the limits that no pin can lift, then the author's own exclusions. */
function findCause(
  candidate: Candidate, task: ContextTask, awareness?: Awareness, when?: EntryTime,
): OmissionCause | undefined {
  const { entry } = candidate;
  if (entry.externalUse === 'forbidden') {
    return 'external-forbidden';
  }
  if (entry.status === 'deprecated') {
    return 'deprecated';
  }
  // In this version of the story it is not true, not even as something to come.
  if (when?.time === 'excluded') {
    return 'other-branch';
  }
  if (awareness) {
    const { state } = awareness;
    if (state === 'unknown') {
      return 'not-known';
    }
    if (isAhead(when?.time) && !task.excluded.includes(entry.id)) {
      // Nobody can know the future. Only the author's own choice adds it, as a limit.
      if (!isPinned(candidate)) {
        return 'not-yet';
      }
      // The character has another version, so even as a limit it would tell the truth.
      return state === 'belief' ? 'not-known' : undefined;
    }
    if (state === 'later') {
      return 'learned-later';
    }
    if (state === 'undecided' && !isHandPicked(candidate) && !task.excluded.includes(entry.id)) {
      return 'knowledge-undecided';
    }
    // Nothing says that the character knows this, so only the author can add it.
    if (state === 'unrecorded' && !isHandPicked(candidate) &&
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

function getPriority(
  candidate: Candidate, coreTypes: readonly string[], focus: SceneFocus | undefined,
): Priority {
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
  if (!isAmbiguous && isInFocus(focus, entry)) {
    return 1;
  }
  if (isAmbiguous || isUndeclaredOnly(candidate) || distance > 1) {
    return 3;
  }
  if (entry.type && coreTypes.includes(entry.type)) {
    return 1;
  }
  return distance === 0 || has('reference', 'link') ? 2 : 3;
}

interface Ranked extends Candidate {
  priority: Priority;
  /** How strongly the viewpoint character holds it. */
  strength: number;
  /** A relation that no longer holds. */
  isOver: boolean;
}

function comparePriority(a: Ranked, b: Ranked, focus: SceneFocus | undefined): number {
  return a.priority - b.priority || Number(a.isOver) - Number(b.isOver) || b.strength - a.strength ||
    Number(isHandPicked(b)) - Number(isHandPicked(a)) || compareFocus(focus, a.entry, b.entry) ||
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

/** The character whose view is taken, unless their name must not leave the project. */
function findViewpoint(
  index: ProjectIndex, { viewpoint }: ContextTask,
): IndexedEntry | undefined {
  const matches = viewpoint === undefined ? [] : resolveId(index, { id: viewpoint });
  return matches.length === 1 && matches[0]!.externalUse !== 'forbidden' ? matches[0] : undefined;
}

/** Whether a name may appear. One that the viewpoint character does not know may not. */
function canName(entry: IndexedEntry, getAwarenessOf: GetAwareness): boolean {
  return entry.externalUse !== 'forbidden' &&
    ['known', 'unrecorded', undefined].includes(getAwarenessOf(entry)?.state);
}

function canNameEnds({ from, to }: RelationEnds, getAwarenessOf: GetAwareness): boolean {
  return from.length === 1 && to.length === 1 &&
    [...from, ...to].every((entry) => canName(entry, getAwarenessOf));
}

/** Moves relations between the same two into story order, within the places that they hold. */
function sortRelations(index: ProjectIndex, items: ContextItem[]): void {
  const groups = new Map<string, number[]>();
  items.forEach(({ entry, relation, when }, position) => {
    const ends = relation === undefined ? undefined : findEnds(index, entry);
    if (ends) {
      const key = [isAhead(when?.time) && when?.time, ends.from[0]!.path, ends.to[0]!.path].join('\n');
      groups.set(key, [...(groups.get(key) ?? []), position]);
    }
  });
  for (const positions of groups.values()) {
    const group = positions.map((position) => items[position]!);
    sortByStart(index, group.map(({ entry }) => entry)).forEach(({ entry }, place) => {
      items[positions[place]!] = group.find((item) => item.entry === entry)!;
    });
  }
}

/** These values are only needed for sorting. */
function withoutRank<T extends Ranked>(
  { strength: _, isOver: __, ...rest }: T,
): Omit<T, 'strength' | 'isOver'> {
  return rest;
}

/** Selects background for one task. The same input always gives the same result. */
export function buildContext(
  index: ProjectIndex,
  task: ContextTask,
  scan: ScanInput,
  replyFormat = '',
): ContextResult {
  const settings = getSettings(task, index.config);
  const mode = findMode(task.mode, index.config);
  const { language } = index.config;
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
  const getAwarenessOf = createAwareness(index, task, getTime);
  const getRelation = (entry: IndexedEntry) => {
    const ends = findEnds(index, entry);
    return ends && { ends, state: getTime && getRelationState(index, entry, getTime) };
  };
  // What the future or a secret leads to would hint at it. The position itself is where to start.
  const canLead = (entry: IndexedEntry) => {
    const state = getAwarenessOf(entry)?.state;
    return entry.id === task.position
      ? state !== 'unknown' && state !== 'belief'
      : (state === undefined || state === 'known' || state === 'unrecorded') &&
        !isAhead(getTime?.(entry).time) && getTime?.(entry).time !== 'excluded';
  };
  const canExpand = (entry: IndexedEntry) =>
    entry.externalUse !== 'forbidden' && entry.status !== 'deprecated' &&
    !task.excluded.includes(entry.id) && canLead(entry);
  const chapter = findChapter(index, task, scan.currentPath);
  const focus = findSceneFocus(index, chapter, canExpand);
  const candidates = collectCandidates(index, task, scan, canExpand, focus)
    .map((candidate) => ({
      ...candidate, priority: getPriority(candidate, mode.coreTypes, focus),
      strength: getStrength(getAwarenessOf(candidate.entry)),
      isOver: getRelation(candidate.entry)?.state?.state === 'ended',
    }))
    .sort((a, b) => comparePriority(a, b, focus));

  const allowed: typeof candidates = [];
  let automatic = 0;
  for (const candidate of candidates) {
    let cause = findCause(
      candidate, task, getAwarenessOf(candidate.entry), getTime?.(candidate.entry));
    if (!cause && !isHandPicked(candidate) && ++automatic > settings.candidateLimit) {
      cause = 'candidate-limit';
    }
    if (!cause) {
      allowed.push(candidate);
      continue;
    }
    omitted.push({ ...withoutRank(candidate), cause });
    if (candidate.priority === 0) {
      blockers.push({ code: 'required-blocked', entry: candidate.entry, cause });
    }
  }

  const instructions = [
    mode.instruction, task.instruction, ...Object.values(task.limits ?? {}), replyFormat,
  ].filter(Boolean).join('\n');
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
    ? index.entries.filter((entry) => isAhead(getTime(entry).time))
    : []);

  // Attitudes only matter between characters that the task is about. Missing records of what the
  // viewpoint character knows or a lack of space do not change what the task is about.
  const involved = new Set([...allowed, ...omitted.filter(({ cause }) =>
    cause === 'knowledge-unrecorded' || cause === 'candidate-limit')].map(({ entry }) => entry));
  const describeAttitudes = (entry: IndexedEntry): string[] =>
    // What others feel is theirs alone, so a viewpoint character only has their own attitudes.
    !entry.attitudes?.length || task.viewpoint !== undefined && task.viewpoint !== entry.id
      ? []
      : getAttitudes(index, entry, getTime)
        .filter(({ to }) => involved.has(to) && canName(to, getAwarenessOf))
        .map(({ to, numbers }) => describeAttitude(entry.name, to.name, numbers, language));

  // Someone can belong to a group in secret, which these lines must not give away.
  const inheritance = createInheritance(index, {
    getTime,
    accepts: (relation) => relation.externalUse !== 'forbidden' &&
      ['known', undefined].includes(getAwarenessOf(relation)?.state),
  });
  const describeInherited = (entry: IndexedEntry) => inheritance.findInherited(entry)
    .flatMap(({ entry: source, group, others: [other], isOutgoing, isMutual = false, isPartial,
      isOnlyMembers }) => {
      const state = getTime && getRelationState(index, source, getTime);
      if (isOnlyMembers || source.externalUse === 'forbidden' || task.excluded.includes(source.id) ||
          !['known', undefined].includes(getAwarenessOf(source)?.state) ||
          state && isOutOfForce(state) ||
          ![group, other!].every((end) => canName(end, getAwarenessOf))) {
        return [];
      }
      const numbers = describeNumbers(getSharedNumbers(index, source, getTime)
        .filter(({ field }) => !isPartial || field.isByDirection), language);
      const [from, to] = isOutgoing ? [entry, other!] : [other!, entry];
      return [{
        source, text: describeRelation(
          from.name, to.name, { ...getNature(index, source), isMutual },
          // Without events, the relation simply holds, and only the member's own times matter.
          getTime?.(source).time ? state : undefined, language) +
          (numbers && (/^zh/i.test(language) ? '，' : ', ') + numbers) +
          describeStance(group.name, isOutgoing, language),
      }];
    });

  const items: (ContextItem & Ranked)[] = [];
  const beliefs: ContextBelief[] = [];
  const viewpoint = findViewpoint(index, task);
  let background = 0;
  for (const candidate of allowed) {
    const { entry, priority } = candidate;
    const awareness = getAwarenessOf(entry);
    const { knowledge } = awareness ?? {};
    if (awareness?.state === 'belief') {
      // Without a character who may be named, there is no one to attribute it to.
      if (!viewpoint) {
        omitted.push({ ...withoutRank(candidate), cause: 'not-known' });
        if (priority === 0) {
          blockers.push({ code: 'required-blocked', entry, cause: 'not-known' });
        }
        continue;
      }
      const belief = describeKnowledge(
        viewpoint.name, knowledge!, toPlainLinks(knowledge!.belief!, index), language);
      const tokens = estimateTokens(belief);
      if (background + tokens > available && priority !== 0) {
        omitted.push({ ...withoutRank(candidate), cause: 'over-budget' });
        continue;
      }
      background += tokens;
      beliefs.push({
        ...withoutRank(candidate), knowledge: knowledge!, belief, tokens, notices: [
          ...(entry.externalUse === 'confirm' ? ['confirm-external' as const] : []),
          ...(getTime && !knowledge!.since ? ['learning-unrecorded' as const] : []),
          ...(createNameFinder([entry])(belief) ? ['belief-names-entry' as const] : []),
          ...(mentionsForbidden(belief) ? ['mentions-forbidden' as const] : []),
          ...(mentionsFuture(belief) ? ['mentions-future' as const] : []),
        ],
      });
      continue;
    }
    // Full knowledge needs no words. It is what every reader of the background assumes.
    const recall = viewpoint && knowledge && knowledge.strength < 100 &&
      !isAhead(getTime?.(entry).time)
      ? describeKnowledge(viewpoint.name, knowledge, entry.name, language)
      : undefined;
    const related = getRelation(entry);
    const shared = describeNumbers(getSharedNumbers(index, entry, getTime), language);
    const relation = related && canNameEnds(related.ends, getAwarenessOf)
      ? describeRelation(related.ends.from[0]!.name, related.ends.to[0]!.name,
        getNature(index, entry), related.state, language) +
        (shared && (/^zh/i.test(language) ? '，' : ', ') + shared)
      : undefined;
    const attitudes = describeAttitudes(entry);
    const extraTokens = [recall, relation, ...attitudes]
      .reduce((sum, line) => sum + (line ? estimateTokens(line) : 0), 0);
    const taken = isAhead(getTime?.(entry).time) ? [] : describeInherited(entry);
    const takenTokens = taken.reduce((sum, { text }) => sum + estimateTokens(text), 0);
    const versions = listVersions(entry, index, task.summarized.includes(entry.id));
    // Required text is kept whole even when it does not fit; the shortage is reported below.
    const version = versions.find(({ tokens }) => background + extraTokens + tokens <= available) ??
      (priority === 0 ? versions[0] : undefined);
    if (!version) {
      omitted.push({ ...withoutRank(candidate), cause: 'over-budget' });
      continue;
    }
    // The entry itself matters more than what its groups think, so these lines never displace it.
    const inherited = background + extraTokens + version.tokens + takenTokens <= available
      ? taken : [];
    const lineTokens = extraTokens + (inherited.length ? takenTokens : 0);
    background += version.tokens + lineTokens;
    const notices = [...version.notices];
    if (entry.status !== 'spec') {
      notices.push('unsettled');
    }
    if (candidate.isAmbiguous) {
      notices.push('ambiguous-name');
    }
    if ([entry, ...inherited.map(({ source }) => source)]
      .some(({ externalUse }) => externalUse === 'confirm')) {
      notices.push('confirm-external');
    }
    if (awareness?.state === 'unrecorded') {
      notices.push('knowledge-unrecorded');
    }
    if (awareness?.state === 'undecided') {
      notices.push('knowledge-undecided');
    }
    if (getTime && knowledge?.source === 'record' && !knowledge.since) {
      notices.push('learning-unrecorded');
    }
    if ([version, ...inherited].some(({ text }) => mentionsForbidden(text))) {
      notices.push('mentions-forbidden');
    }
    const when = getTime?.(entry);
    if (when && !isAhead(when.time) && mentionsFuture(version.text)) {
      notices.push('mentions-future');
    }
    // The author may need it to prepare the reveal, so it is never left out for this.
    if (chapter && isRevealedLater(index, entry, chapter)) {
      notices.push('revealed-later');
    }
    items.push({
      ...candidate, ...version, tokens: version.tokens + lineTokens,
      ...(recall ? { recall } : {}), ...(relation ? { relation } : {}),
      ...(attitudes.length ? { attitudes } : {}),
      ...(inherited.length ? { inherited: inherited.map(({ text }) => text) } : {}),
      notices, section: TYPE_SECTIONS[entry.type ?? ''] ?? 'other',
      ...(when ? { when } : {}),
    });
  }
  // Another entry can still tell what the character does not know. The author has to look at it.
  const mentionsUnknown = createNameFinder([
    ...beliefs,
    // The title or text of a relation can name an end that its own line leaves out.
    ...items.flatMap(({ entry }) => Object.values(findEnds(index, entry) ?? {}).flat())
      .filter((entry) => ['unknown', 'belief', 'later'].includes(getAwarenessOf(entry)?.state ?? ''))
      .map((entry) => ({ entry })),
    ...omitted.filter(({ cause }) => cause === 'not-known' || cause === 'learned-later'),
  ].map(({ entry }) => entry));
  items.filter(({ text, when }) => !isAhead(when?.time) && mentionsUnknown(text))
    .forEach(({ notices }) => notices.push('mentions-unknown'));
  if (background > available || available < 0) {
    blockers.push({ code: 'required-over-budget', missing: background - available });
  }

  // Sorting for output comes last, so it cannot change what was kept.
  const order = [...new Set([...task.sectionOrder, ...SECTIONS])];
  const isFuture = ({ when }: ContextItem) =>
    when?.time === 'future' ? 1 : when?.time === 'possible' ? 2 : 0;
  items.sort((a, b) => isFuture(a) - isFuture(b) ||
    order.indexOf(a.section) - order.indexOf(b.section) ||
    comparePriority(a, b, focus));
  const output = items.map((item): ContextItem => withoutRank(item));
  sortRelations(index, output);
  return {
    items: output,
    beliefs,
    omitted,
    blockers,
    tokens: { background, available, instruction },
    ...(mode.instruction ? { modeInstruction: mode.instruction } : {}),
    imagesOfUnknownCost: task.attachments.length,
  };
}
