import type { SourcePosition } from '../core/entry-parser';
import { listUndeclaredReferences } from '../core/project-index';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { CLUE_ROLES } from '../core/story-fields';
import type { ClueRole, Scene } from '../core/story-fields';
import { getScenePosition, isReadBefore } from './scenes';

/** One place that plants, hints at or resolves a storyline. */
export interface CluePlace extends SourcePosition {
  entry: IndexedEntry;
  role: ClueRole;
  /** Set when the place is a scene. */
  scene?: Scene;
  /** Place in the list of the chapter, from 0. */
  position?: number;
}

export type StorylineIssue =
  /** Something was planted, but nothing resolves it. */
  | 'unresolved'
  /** Something is resolved that was never planted. */
  | 'unplanted'
  /** Readers may see how it ends before they see any clue. */
  | 'early';

export interface Storyline {
  clues: CluePlace[];
  issues: StorylineIssue[];
  /** Resolving scenes that readers may see first. */
  early: CluePlace[];
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** Finds a scene of a chapter by its heading. */
export function findScene(chapter: IndexedEntry, heading: string): number {
  return chapter.story?.scenes.findIndex((scene) =>
    scene.heading !== undefined && sameText(scene.heading.text, heading)) ?? -1;
}

type Clues = ReadonlyMap<string, readonly CluePlace[]>;

const cache = new WeakMap<ProjectIndex, Clues>();

/** Collects the places from both sides, because a secret storyline is only named on its own. */
function mapClues(index: ProjectIndex): Clues {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const clues = new Map<string, CluePlace[]>();
  const add = (storyline: IndexedEntry, place: CluePlace) => {
    const places = clues.get(storyline.path) ?? [];
    clues.set(storyline.path, places);
    const isKnown = places.some(({ entry, role, position }) =>
      entry === place.entry && role === place.role && position === place.position);
    if (!isKnown) {
      places.push(place);
    }
  };
  const addAll = (id: string, place: CluePlace) =>
    resolveId(index, { id, target: 'storyline' })
      .filter(({ type }) => type === 'storyline').forEach((storyline) => add(storyline, place));
  for (const entry of index.entries) {
    entry.story?.scenes.forEach((scene, position) => {
      const at = getScenePosition({ chapter: entry, scene });
      CLUE_ROLES.forEach((role) => scene[role].forEach(({ id }) =>
        addAll(id, { entry, role, scene, position, ...at })));
    });
    for (const role of CLUE_ROLES) {
      const values = [
        ...entry.references.filter(({ field }) => field === role).flatMap(({ values: ids }) => ids),
        ...listUndeclaredReferences(index, entry).filter(({ field }) => field === role),
      ];
      values.forEach(({ id, line, column }) => addAll(id, { entry, role, line, column }));
    }
    for (const { in: target, heading, role } of entry.clues ?? []) {
      for (const place of resolveId(index, { id: target.id })) {
        const position = heading ? findScene(place, heading.text) : -1;
        const scene = place.story?.scenes[position];
        const at = scene ? getScenePosition({ chapter: place, scene }) : place.idPosition;
        add(entry, { entry: place, role, ...(scene ? { scene, position } : {}), ...at });
      }
    }
  }
  cache.set(index, clues);
  return clues;
}

/** Lists the places of a storyline without checking them. */
export function listClues(index: ProjectIndex, storyline: IndexedEntry): readonly CluePlace[] {
  return mapClues(index).get(storyline.path) ?? [];
}

/** Whether readers may reach a resolving scene without any clue before it. */
function isEarly(index: ProjectIndex, end: CluePlace, clues: readonly CluePlace[]): boolean {
  const { entry: chapter, scene, position } = end;
  if (!scene || position === undefined) {
    // Outside a scene nothing says when readers see it.
    return false;
  }
  return !clues.some((clue) => {
    if (clue.scene && clue.position !== undefined) {
      return isReadBefore(index,
        { chapter: clue.entry, scene: clue.scene, position: clue.position },
        { chapter, scene, position });
    }
    // The storyline names the chapter without a scene, so the order inside it is unknown.
    return clue.entry === chapter;
  });
}

export function describeStoryline(index: ProjectIndex, storyline: IndexedEntry): Storyline {
  const clues = [...listClues(index, storyline)];
  const ends = clues.filter(({ role }) => role === 'pays_off');
  const starts = clues.filter(({ role }) => role !== 'pays_off');
  const { progress } = storyline.fields;
  // The author left it open on purpose, or gave it up.
  if (progress === 'open' || progress === 'dropped') {
    return { clues, issues: [], early: [] };
  }
  const early = starts.length ? ends.filter((end) => isEarly(index, end, starts)) : [];
  return {
    clues,
    early,
    issues: [
      ...(starts.length && !ends.length ? ['unresolved' as const] : []),
      ...(ends.length && !starts.length ? ['unplanted' as const] : []),
      ...(early.length ? ['early' as const] : []),
    ],
  };
}
