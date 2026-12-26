import type { SourcePosition } from '../core/entry-parser';
import { isGeneratedId } from '../core/entry';
import { findSection } from '../core/headings';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import { findDeclaredTargets } from '../core/related-entries';
import type { Scene, SceneList } from '../core/story-fields';
import { findReadings } from './reading-order';
import type { Seen } from './reading-order';

export interface ScenePlace {
  chapter: IndexedEntry;
  scene: Scene;
  /** Place in the list of the chapter, from 0. */
  position: number;
}

/**
 * What appears in a chapter: entries in its fields, and in those of the events of its scenes.
 * Entries that must not lead anywhere, such as secrets, can be left out.
 */
export function findPresent(
  index: ProjectIndex, chapter: IndexedEntry, canLead: (entry: IndexedEntry) => boolean = () => true,
): IndexedEntry[] {
  const events = (chapter.story?.scenes ?? []).flatMap((scene) =>
    scene.events.flatMap(({ id }) => resolveId(index, { id })));
  return [...new Set([chapter, ...events.filter(canLead)].flatMap((entry) =>
    findDeclaredTargets(index, entry).map((item) => item.entry)))];
}

/** The characters among them. */
export function findCast(index: ProjectIndex, chapter: IndexedEntry): IndexedEntry[] {
  return findPresent(index, chapter).filter(({ type }) => type === 'character');
}

/** A scene that names an entry, with what it does with it. */
export interface Appearance extends ScenePlace {
  list: SceneList;
}

type Appearances = ReadonlyMap<string, readonly Appearance[]>;

const LISTS: readonly SceneList[] =
  ['events', 'mentions', 'reveals', 'plants', 'hints', 'pays_off'];

const cache = new WeakMap<ProjectIndex, Appearances>();

function mapAppearances(index: ProjectIndex): Appearances {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const appearances = new Map<string, Appearance[]>();
  for (const chapter of index.entries) {
    chapter.story?.scenes.forEach((scene, position) => {
      for (const list of LISTS) {
        for (const { id } of scene[list]) {
          for (const { path } of resolveId(index, { id })) {
            const places = appearances.get(path) ?? [];
            places.push({ chapter, scene, position, list });
            appearances.set(path, places);
          }
        }
      }
    });
  }
  cache.set(index, appearances);
  return appearances;
}

/** Scenes that name an entry, by file and then in the order of the scenes. */
export function findAppearances(index: ProjectIndex, entry: IndexedEntry): readonly Appearance[] {
  return mapAppearances(index).get(entry.path) ?? [];
}

/** Where to open a scene: its text, or its item in the list while it is only planned. */
export function getScenePosition({ chapter, scene }: Pick<ScenePlace, 'chapter' | 'scene'>):
SourcePosition {
  const heading = scene.heading && findSection(chapter.headings, scene.heading.text);
  const { line, column } = heading ?? scene;
  return { line, column };
}

/** Whether readers have certainly read one scene before they reach another. */
export function isReadBefore(index: ProjectIndex, first: ScenePlace, second: ScenePlace): boolean {
  // Some versions of the story skip a scene with a scope.
  if (first.scene.scope !== undefined) {
    return false;
  }
  if (first.chapter.path === second.chapter.path) {
    return first.position < second.position;
  }
  const readings = findReadings(index, second.chapter);
  return readings.length > 0 &&
    readings.every(({ getSeen }) => getSeen(first.chapter) === 'always');
}

/**
 * Scenes in which readers can first learn something. Readers who choose their own way may have
 * several of them.
 */
export function findFirstReveals(index: ProjectIndex, entry: IndexedEntry): Appearance[] {
  const reveals = findAppearances(index, entry).filter(({ list }) => list === 'reveals');
  return reveals.filter((reveal) =>
    !reveals.some((other) => other !== reveal && isReadBefore(index, other, reveal)));
}

/** Whether every reveal of an entry certainly comes after the readers enter the chapter. */
export function isRevealedLater(
  index: ProjectIndex, entry: IndexedEntry, chapter: IndexedEntry,
): boolean {
  const reveals = findAppearances(index, entry).filter(({ list }) => list === 'reveals');
  const readings = findReadings(index, chapter);
  return reveals.length > 0 && readings.length > 0 && reveals.every((reveal) =>
    reveal.chapter.path !== chapter.path &&
    readings.every(({ getSeen }) => getSeen(reveal.chapter) === 'never'));
}

/** One thing that readers must know before a chapter, seen from one of its lists. */
export interface Requirement extends SourcePosition {
  text: string;
  /** Missing when the text is a plain sentence, which cannot be checked. */
  entry?: IndexedEntry;
  /** List by which readers arrive. */
  list?: IndexedEntry;
  isCertain: boolean;
  /** Scenes that show it, and whether readers have seen them. */
  shown: (Appearance & { seen: Seen })[];
}

/** Checks whether readers certainly know what a chapter requires. */
export function checkRequirements(index: ProjectIndex, chapter: IndexedEntry): Requirement[] {
  return (chapter.story?.requires ?? []).flatMap(({ id, line, column }): Requirement[] => {
    const base = { text: id, line, column };
    const [entry, ...others] = resolveId(index, { id });
    if (!entry || others.length) {
      // Missing and duplicate IDs have their own message.
      return entry || isGeneratedId(id) ? [] : [{ ...base, isCertain: false, shown: [] }];
    }
    const places = findAppearances(index, entry)
      .filter(({ list }) => list === 'events' || list === 'reveals');
    return findReadings(index, chapter).map(({ list, getSeen, hasSeenAny }) => {
      const shown = places.map((place) => {
        const seen = getSeen(place.chapter);
        return {
          ...place,
          seen: seen === 'always' && place.scene.scope !== undefined ? 'maybe' as const : seen,
        };
      });
      return {
        ...base, entry, shown, ...(list ? { list } : {}),
        // Readers of different lines can learn the same in different chapters.
        isCertain: shown.some(({ seen }) => seen === 'always') || hasSeenAny(places
          .filter(({ scene }) => scene.scope === undefined).map((place) => place.chapter)),
      };
    });
  });
}
