import type { SourcePosition } from '../core/entry-parser';
import type {
  FileProblem, IndexedEntry, ProjectDiagnostic, ProjectDiagnosticCode, ProjectIndex,
} from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findDeadlocks } from './reading-order';
import { checkRequirements, getScenePosition } from './scenes';
import { findOrderCircles } from './story-order';
import { describeStoryline, findScene } from './storylines';
import type { StorylineIssue } from './storylines';

const ISSUE_CODES: Readonly<Record<StorylineIssue, ProjectDiagnosticCode>> = {
  unresolved: 'storyline-unresolved',
  unplanted: 'storyline-unplanted',
  early: 'storyline-early',
};

const at = ({ path }: IndexedEntry, { line, column }: SourcePosition) => ({ path, line, column });

/** Checks that need the order of the whole story. The index itself only checks references. */
export function checkStory(index: ProjectIndex): FileProblem[] {
  const problems = new Map<string, ProjectDiagnostic[]>();
  const report = ({ path }: IndexedEntry, problem: ProjectDiagnostic) => {
    problems.set(path, [...problems.get(path) ?? [], problem]);
  };
  for (const circle of findOrderCircles(index)) {
    const { from, field, to, line, column } = circle[0]!;
    report(from, {
      code: 'story-order-cycle', field, id: to.id, line, column,
      names: [...circle.map((link) => link.from.name), from.name],
      related: circle.slice(1).map((link) => at(link.from, link)),
    });
  }
  for (const { chapters, place: { id, line, column } } of findDeadlocks(index)) {
    const [first, ...others] = chapters;
    report(first!, {
      code: 'unlock-cycle', field: 'unlock', id, line, column,
      names: [...chapters, first!].map(({ name }) => name),
      related: others.map((chapter) => at(chapter, chapter.idPosition)),
    });
  }
  for (const entry of index.entries) {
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
