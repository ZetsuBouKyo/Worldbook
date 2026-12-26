import * as vscode from 'vscode';
import type { Blocker, Notice, OmissionCause } from '../context/build-context';
import type { Candidate, Reason } from '../context/scan';
import { findMode } from '../context/task';
import type { ContextMode, Section } from '../context/task';
import type { CustomMode, ProjectConfig } from '../core/project-config';
import type { CategoryFilter } from '../core/relation-kinds';
import type { RelationState } from '../narrative/relation-state';
import type { EntryTime, PositionSide } from '../narrative/story-position';
import { getEntryLabel } from './entry-label';

export function getModeLabel(mode: string, config: ProjectConfig): string {
  const { l10n } = vscode;
  const custom = config.contextModes.find(({ key }) => key === mode);
  return custom ? custom.label : {
    'new-character': l10n.t('New character'),
    'new-chapter': l10n.t('New chapter'),
    'free-ideas': l10n.t('Free ideas'),
  }[findMode(mode, config).key as ContextMode];
}

/** Says what each mode is for, because the names alone suggest that only new entries are possible. */
export function getModePurpose(mode: ContextMode): string {
  const { l10n } = vscode;
  return {
    'new-character': l10n.t(
      'Write or refine a character. Countries come before other related entries.'),
    'new-chapter': l10n.t(
      'Write, extend or revise a scene. What its scenes name comes first.'),
    'free-ideas': l10n.t(
      'Look for ideas. Uses only what you point at, so that nothing is narrowed too early.'),
  }[mode];
}

/** What the author wrote about a mode, or else what it puts first. */
export function getCustomPurpose(
  { description, priorityTypes }: CustomMode, { types }: ProjectConfig,
): string | undefined {
  const labels = types.filter(({ key }) => priorityTypes.includes(key)).map(({ label }) => label);
  return description ??
    (labels.length ? vscode.l10n.t('Comes first: {0}', labels.join(', ')) : undefined);
}

export function getSectionLabel(section: Section): string {
  const { l10n } = vscode;
  return {
    world: l10n.t('World and places'),
    time: l10n.t('Events and time'),
    people: l10n.t('Characters and relations'),
    other: l10n.t('Other settings'),
  }[section];
}

export function getSideLabel(side: PositionSide = 'at'): string {
  const { l10n } = vscode;
  return { before: l10n.t('Before'), at: l10n.t('During'), after: l10n.t('After') }[side];
}

export function describeTime({ time, isEnded }: EntryTime): string {
  const { l10n } = vscode;
  if (isEnded) {
    return l10n.t('Ended before the story position');
  }
  switch (time) {
    case 'past':
      return l10n.t('Already happened');
    case 'present':
      return l10n.t('Happens at the story position');
    case 'future':
      return l10n.t('Settled future');
    case 'undecided':
      return l10n.t('Order not decided');
    case 'possible':
      return l10n.t('May happen, depending on the line of the story');
    case 'excluded':
      return l10n.t('Only happens in another line of the story');
    case undefined:
      return l10n.t('No time recorded');
  }
}

export function describeCategory(category: CategoryFilter): string {
  const { l10n } = vscode;
  return {
    kinship: l10n.t('Kinship'), affection: l10n.t('Affection'), conflict: l10n.t('Conflict'),
    hierarchy: l10n.t('Hierarchy'), cooperation: l10n.t('Cooperation'),
    debt: l10n.t('Debts and grudges'), nature: l10n.t('Nature'), none: l10n.t('No category'),
  }[category];
}

export function describeRelationState({ state, endsHere }: RelationState): string {
  const { l10n } = vscode;
  return endsHere ? l10n.t('In force, ends here') : {
    active: l10n.t('In force'), ended: l10n.t('Ended'), later: l10n.t('Not started'),
    undecided: l10n.t('Order not decided'), possible: l10n.t('May happen'),
    excluded: l10n.t('Does not happen'),
  }[state];
}

export function describeReason({ kind, term = '', field = '', from }: Reason): string {
  const { l10n } = vscode;
  const source = from ? getEntryLabel(from) : '';
  switch (kind) {
    case 'required':
      return l10n.t('Required by you');
    case 'pinned':
      return l10n.t('Pinned by you');
    case 'position':
      return l10n.t('Story position');
    case 'viewpoint':
      return l10n.t('Viewpoint character');
    case 'current':
      return l10n.t('Entry being edited');
    case 'name':
      return l10n.t('Name in the text: {0}', term);
    case 'alias':
      return l10n.t('Alias in the text: {0}', term);
    case 'keyword':
      return l10n.t('Keyword in the text: {0}', term);
    case 'reference':
      return l10n.t('Referenced by {0} ({1})', source, field);
    case 'link':
      return from ? l10n.t('Linked from {0}', source) : l10n.t('Linked in the scanned text');
    case 'backlink':
      return l10n.t('Refers to {0}', source);
    case 'scene':
      return l10n.t('Appears in the scenes of {0}', source);
  }
}

/** The entries that led from a starting entry to an indirect one. */
export function describeWay({ via }: Candidate): string {
  return vscode.l10n.t('By way of: {0}', via.map(getEntryLabel).join(' → '));
}

export function describeCause(cause: OmissionCause): string {
  const { l10n } = vscode;
  return {
    'external-forbidden': l10n.t('Must not leave the project'),
    deprecated: l10n.t('Deprecated'),
    'not-known': l10n.t('The viewpoint character does not know this'),
    'knowledge-unrecorded': l10n.t('No record that the viewpoint character knows this'),
    'not-yet': l10n.t('Happens after the story position, so the viewpoint character cannot know it'),
    'other-branch': l10n.t('Only happens in another line of the story than the story position'),
    'learned-later': l10n.t('The viewpoint character learns this only after the story position'),
    'knowledge-undecided':
      l10n.t('Not clear whether the viewpoint character knows this at the story position'),
    excluded: l10n.t('Excluded by you'),
    'candidate-limit': l10n.t('Over the entry limit'),
    'over-budget': l10n.t('No room left'),
  }[cause];
}

export function describeNotice(notice: Notice): string {
  const { l10n } = vscode;
  return {
    unsettled: l10n.t('Not settled yet'),
    'ambiguous-name': l10n.t('Several entries share this name'),
    'confirm-external': l10n.t('Confirm before handing over'),
    'knowledge-unrecorded': l10n.t('No record that the viewpoint character knows this'),
    'summary-stale': l10n.t('The summary may be out of date'),
    'summary-unconfirmed': l10n.t('The summary was never confirmed'),
    'summary-missing': l10n.t('No summary, so the full text is used'),
    'mentions-forbidden': l10n.t('Mentions an entry that must not leave the project'),
    'revealed-later': l10n.t('Readers learn this only after the present chapter'),
    'mentions-future': l10n.t('Mentions something that happens after the story position'),
    'knowledge-undecided':
      l10n.t('Not clear whether the viewpoint character knows this at the story position'),
    'learning-unrecorded': l10n.t('No record of when the viewpoint character learned this'),
    'mentions-unknown':
      l10n.t('Mentions something that the viewpoint character does not know or gets wrong'),
    'belief-names-entry': l10n.t('What the character believes contains the name of the entry'),
  }[notice];
}

export function describeBlocker(blocker: Blocker): string {
  const { l10n } = vscode;
  switch (blocker.code) {
    case 'required-blocked':
      return l10n.t('{0} is required but cannot be included: {1}',
        getEntryLabel(blocker.entry), describeCause(blocker.cause));
    case 'required-over-budget':
      return l10n.t(
        'Required text is about {0} tokens over the limit. Raise it, use a summary or narrow down.',
        blocker.missing);
    case 'instruction-mentions-forbidden':
      return l10n.t('Your instructions mention {0}, which must not leave the project.',
        getEntryLabel(blocker.entry));
    case 'id-missing':
      return l10n.t('No entry in this project has the ID "{0}".', blocker.id);
  }
}
