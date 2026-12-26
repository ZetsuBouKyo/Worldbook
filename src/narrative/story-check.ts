import type { SourcePosition } from '../core/entry-parser';
import type {
  FileProblem, IndexedEntry, ProjectDiagnostic, ProjectDiagnosticCode, ProjectIndex,
} from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findKindSettings } from '../core/relation-kinds';
import { findGroupCircles, GROUP_TYPE } from './groups';
import { listSharedNumbers } from './numbers';
import { findDeadlocks } from './reading-order';
import { findEnds } from './relation-state';
import { checkRequirements, findAppearances, getScenePosition, isReadBefore } from './scenes';
import { findOrderCircles, isEarlier, listUnusedLoopStarts } from './story-order';
import { describeStoryline, findScene } from './storylines';
import type { StorylineIssue } from './storylines';

const ISSUE_CODES: Readonly<Record<StorylineIssue, ProjectDiagnosticCode>> = {
  unresolved: 'storyline-unresolved',
  unplanted: 'storyline-unplanted',
  early: 'storyline-early',
};

const at = ({ path }: IndexedEntry, { line, column }: SourcePosition) => ({ path, line, column });

/** Settings of a relation that only have an effect when an end is a group. */
function checkGroupEnds(index: ProjectIndex, entry: IndexedEntry): ProjectDiagnostic[] {
  const { appliesToMembers: members } = entry;
  const isMember = findKindSettings(index.config, entry)?.isMembership;
  const ends = members || isMember ? findEnds(index, entry) : undefined;
  if (!ends) {
    return [];
  }
  // An end that is empty or cannot be found has a message of its own.
  const isWrong = (name: 'from' | 'to') =>
    ends[name].length > 0 && !ends[name].some(({ type }) => type === GROUP_TYPE);
  const wrong = (['from', 'to'] as const)
    .find((name) => members && [name, 'both'].includes(members.ends) && isWrong(name));
  const target = entry.references.find(({ field }) => field === 'to')!.values[0];
  return [
    ...(wrong ? [{
      code: 'members-without-group' as const, field: 'applies_to_members',
      line: members!.line, column: members!.column,
    }] : []),
    ...(isMember && isWrong('to') ? [{
      code: 'membership-without-group' as const, field: 'to', id: target!.id,
      line: target!.line, column: target!.column,
    }] : []),
  ];
}

/** Finds an entry that ends before it begins. */
function checkValidity(index: ProjectIndex, entry: IndexedEntry): ProjectDiagnostic | undefined {
  const fields = index.config.types.find(({ key }) => key === entry.type)?.references ?? [];
  const read = (key: 'isValidFrom' | 'isValidUntil') => {
    const field = fields.find((reference) => reference[key])?.field;
    const reference = entry.references.find((item) => item.field === field);
    const [value] = reference?.values ?? [];
    const matches = value ? resolveId(index, { id: value.id, target: reference!.target }) : [];
    return matches.length === 1 ? { ...value!, field: field!, event: matches[0]! } : undefined;
  };
  const until = read('isValidUntil');
  const from = until && read('isValidFrom');
  if (!from || !isEarlier(index, until.event, from.event)) {
    return undefined;
  }
  return {
    code: 'validity-reversed', field: until.field, id: until.id,
    names: [until.event.name, from.event.name], line: until.line, column: until.column,
    related: [at(entry, from)],
  };
}

/** The event of a circle that readers meet before all others that they meet. */
function findFirstRead(index: ProjectIndex, circle: readonly IndexedEntry[]): string | undefined {
  const shown = circle.map((entry) => ({ entry, places: findAppearances(index, entry) }))
    .filter(({ places }) => places.length);
  return shown.find(({ entry, places }) => places.some((place) => shown.every((other) =>
    other.entry === entry || other.places.every((later) =>
      isReadBefore(index, place, later) ||
      // Within one scene, only the order of the list can tell.
      later.chapter === place.chapter && later.scene === place.scene &&
        circle.indexOf(entry) < circle.indexOf(other.entry)))))?.entry.name;
}

/** Reports entries that are said to exclude each other, but cannot. */
function checkBranches(index: ProjectIndex, entry: IndexedEntry): ProjectDiagnostic[] {
  const fields = index.config.types.find(({ key }) => key === entry.type)?.references
    .filter(({ isExclusive }) => isExclusive).map(({ field }) => field) ?? [];
  return entry.references.filter(({ field, values }) => fields.includes(field) && values.length)
    .flatMap(({ field, target, values }): ProjectDiagnostic[] => {
      const options = values.flatMap((value) => {
        const matches = resolveId(index, { id: value.id, target });
        return matches.length === 1 ? [{ value, entry: matches[0]! }] : [];
      });
      const [first] = values;
      if (new Set(values.map(({ id }) => id)).size < 2) {
        return [{ code: 'branches-too-few', field, line: first!.line, column: first!.column }];
      }
      return options.flatMap(({ value, entry: later }) => {
        const earlier = options.find((other) =>
          other.entry !== later && isEarlier(index, other.entry, later));
        return earlier ? [{
          code: 'branches-in-line' as const, field, id: value.id,
          names: [later.name, earlier.entry.name], line: value.line, column: value.column,
        }] : [];
      });
    });
}

/** Checks that need the order of the whole story. The index itself only checks references. */
export function checkStory(index: ProjectIndex): FileProblem[] {
  const problems = new Map<string, ProjectDiagnostic[]>();
  const report = ({ path }: IndexedEntry, problem: ProjectDiagnostic) => {
    problems.set(path, [...problems.get(path) ?? [], problem]);
  };
  const circles = [
    ...findOrderCircles(index).map((circle) => ({ code: 'story-order-cycle' as const, circle })),
    ...findGroupCircles(index).map((circle) => ({ code: 'group-cycle' as const, circle })),
  ];
  for (const { code, circle } of circles) {
    const { from, holder = from, field, to, line, column } = circle[0]!;
    const start = code === 'story-order-cycle'
      ? findFirstRead(index, circle.map((link) => link.from)) : undefined;
    report(holder, {
      code, field, id: to.id, line, column,
      names: [...circle.map((link) => link.from.name), from.name],
      ...(start === undefined ? {} : { value: start }),
      related: circle.slice(1).map((link) => at(link.holder ?? link.from, link)),
    });
  }
  for (const entry of listUnusedLoopStarts(index)) {
    report(entry, { code: 'loop-start-unused', field: 'loop_start', ...entry.loopStart! });
  }
  for (const { chapters, place: { id, line, column } } of findDeadlocks(index)) {
    const [first, ...others] = chapters;
    report(first!, {
      code: 'unlock-cycle', field: 'unlock', id, line, column,
      names: [...chapters, first!].map(({ name }) => name),
      related: others.map((chapter) => at(chapter, chapter.idPosition)),
    });
  }
  for (const { entry, ends, number, repeated } of listSharedNumbers(index)) {
    if (repeated.length) {
      report(entry, {
        code: 'shared-number-repeated', field: number.key,
        names: ends.map(({ name }) => name), line: number.line, column: number.column,
        related: repeated.map((other) =>
          at(other, other.sharedNumbers.find(({ key }) => key === number.key)!)),
      });
    }
  }
  for (const entry of index.entries) {
    const reversed = checkValidity(index, entry);
    if (reversed) {
      report(entry, reversed);
    }
    [...checkGroupEnds(index, entry), ...checkBranches(index, entry)]
      .forEach((problem) => report(entry, problem));
    const known = new Set<string>();
    for (const { text: id, entry: needed, isCertain, shown, line, column } of
      checkRequirements(index, entry)) {
      // A chapter can be in several lists, but one message for each requirement is enough.
      if (needed && !isCertain && !known.has(id)) {
        known.add(id);
        report(entry, {
          code: shown.length ? 'requirement-uncertain' : 'requirement-unpresented',
          field: 'requires', id, names: [needed.name], line, column,
          related: shown.map((place) => at(place.chapter, getScenePosition(place))),
        });
      }
    }
    for (const { in: target, heading } of entry.clues ?? []) {
      const chapters = resolveId(index, { id: target.id });
      if (heading && chapters.length &&
          !chapters.some((chapter) => findScene(chapter, heading.text) !== -1)) {
        report(entry, {
          code: 'clue-scene-missing', field: 'clues', id: target.id, section: heading.text,
          line: heading.line, column: heading.column,
        });
      }
    }
    if (entry.type === 'storyline') {
      const { issues, early, clues } = describeStoryline(index, entry);
      for (const issue of issues) {
        report(entry, {
          code: ISSUE_CODES[issue], field: 'id', id: entry.id, names: [entry.name],
          ...entry.idPosition,
          related: (issue === 'early' ? early : clues).map((place) => at(place.entry, place)),
        });
      }
    }
  }
  return [...problems].map(([path, diagnostics]) => ({ path, diagnostics }));
}
