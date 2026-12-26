import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findDeclaredTargets } from '../core/related-entries';
import type { SceneList } from '../core/story-fields';
import { GROUP_TYPE } from '../narrative/groups';
import { findEnds } from '../narrative/relation-state';
import { findPresent } from '../narrative/scenes';
import type { ContextTask } from './task';

/** What the scenes of one chapter are about. Everything else only surrounds them. */
export interface SceneFocus {
  chapter: IndexedEntry;
  /** Entries that the scenes name, by path. */
  named: ReadonlyMap<string, IndexedEntry>;
  /** Characters who appear, by path, with how many of the named entries involve them. */
  cast: ReadonlyMap<string, { entry: IndexedEntry; count: number }>;
  /** Relations between two who appear, by path. Groups count when a scene or its events name them. */
  relations: ReadonlyMap<string, IndexedEntry>;
}

const LISTS: readonly SceneList[] =
  ['events', 'mentions', 'reveals', 'plants', 'hints', 'pays_off'];

/** The chapter at the story position, or else the one being written. */
export function findChapter(
  index: ProjectIndex, { position }: Pick<ContextTask, 'position'>, currentPath?: string,
): IndexedEntry | undefined {
  const chosen = position === undefined ? [] : resolveId(index, { id: position });
  return (chosen.length === 1 ? chosen : index.entries.filter(({ path }) => path === currentPath))
    .find(({ story }) => story);
}

/** Entries that must not lead anywhere, such as secrets, do not count either. */
export function findSceneFocus(
  index: ProjectIndex, chapter: IndexedEntry | undefined, canLead: (entry: IndexedEntry) => boolean,
): SceneFocus | undefined {
  if (!chapter?.story?.scenes.length || !canLead(chapter)) {
    return undefined;
  }
  const read = (lists: readonly SceneList[]) => chapter.story!.scenes.flatMap((scene) =>
    lists.flatMap((list) => scene[list].flatMap(({ id }) => resolveId(index, { id }))));
  const named = new Map(read(LISTS).map((entry) => [entry.path, entry]));
  const findCharacters = (entry: IndexedEntry) => findDeclaredTargets(index, entry)
    .flatMap(({ entry: target }) => target.type === 'character' ? [target] : []);

  const present = findPresent(index, chapter, canLead);
  const groups = new Set([...present, ...named.values()].filter(({ type }) => type === GROUP_TYPE));
  const cast = new Map(present.filter(({ type }) => type === 'character')
    .map((entry) => [entry.path, { entry, count: 0 }]));
  // Two versions of one character can both appear. The one that events and facts name more
  // often is more likely to be meant.
  for (const entry of [...named.values()].filter(canLead)) {
    const known = (entry.knownBy ?? []).flatMap(({ id }) => resolveId(index, { id }));
    for (const { path } of new Set([...findCharacters(entry), ...known])) {
      const member = cast.get(path);
      if (member) {
        member.count += 1;
      }
    }
  }

  // A relation to someone the author left out would bring that character back in by name.
  const appears = (entries: IndexedEntry[]) =>
    entries.length > 0 && entries.every((entry) =>
      (cast.has(entry.path) || groups.has(entry)) && canLead(entry));
  const relations = new Map(index.entries.filter((entry) => {
    const ends = findEnds(index, entry);
    return ends && appears(ends.from) && appears(ends.to);
  }).map((entry) => [entry.path, entry]));
  return { chapter, named, cast, relations };
}

export function isInFocus(focus: SceneFocus | undefined, { path }: IndexedEntry): boolean {
  return focus !== undefined &&
    (focus.named.has(path) || focus.relations.has(path) || focus.cast.has(path));
}

/** Compares entries of one priority. What the scenes name comes first, being short and decisive. */
export function compareFocus(
  focus: SceneFocus | undefined, a: IndexedEntry, b: IndexedEntry,
): number {
  const getPlace = ({ path }: IndexedEntry) => {
    if (!focus || focus.named.has(path)) {
      return 0;
    }
    if (focus.relations.has(path)) {
      return 1;
    }
    const member = focus.cast.get(path);
    // Someone who is only listed gives way to the country and other surroundings.
    return member ? member.count ? 2 : 4 : 3;
  };
  const getCount = ({ path }: IndexedEntry) => focus?.cast.get(path)?.count ?? 0;
  return getPlace(a) - getPlace(b) || getCount(b) - getCount(a);
}
