import type { SourcePosition } from '../core/entry-parser';
import { listRecordIds } from '../core/knowledge-fields';
import { listUndeclaredReferences } from '../core/project-index';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { resolveId } from '../core/reference-lookup';
import type { IdToken } from '../core/reference-lookup';
import { findTextMentions } from '../core/text-mentions';
import type { TextMention } from '../core/text-mentions';

/** One place where an entry refers to another. */
export interface Dependence extends SourcePosition {
  from: IndexedEntry;
  kind: 'reference' | 'link';
  field?: string;
  /** Heading or number of the scene that holds the reference. */
  scene?: string;
}

export interface ImpactItem {
  entry: IndexedEntry;
  /** 1 for entries that refer to the changed entry itself. */
  distance: number;
  /** Entry of the layer before, to which this one refers. */
  via: IndexedEntry;
  /** Every place where the entry refers to `via`. */
  places: Dependence[];
  /** Entries behind this one that the depth limit left out. */
  more: number;
}

/** Files and not IDs identify entries here, because several files can share an ID. */
type Dependents = ReadonlyMap<string, readonly Dependence[]>;

const cache = new WeakMap<ProjectIndex, Dependents>();

/** Looks up every reference once, so that following many layers does not scan the project again. */
function mapDependents(index: ProjectIndex): Dependents {
  const known = cache.get(index);
  if (known) {
    return known;
  }
  const dependents = new Map<string, Dependence[]>();
  const add = (
    place: Dependence, id: string, types: Pick<IdToken, 'target' | 'also'> = {},
  ) => {
    for (const { path } of resolveId(index, { ...types, id })) {
      const places = dependents.get(path);
      if (places) {
        places.push(place);
      } else {
        dependents.set(path, [place]);
      }
    }
  };
  for (const from of index.entries) {
    for (const { field, target, also, values } of from.references) {
      for (const { id, line, column, scene } of values) {
        add({
          from, kind: 'reference', field, line, column, ...(scene === undefined ? {} : { scene }),
        }, id, { target, also });
      }
    }
    for (const { id, field, line, column } of listUndeclaredReferences(index, from)) {
      add({ from, kind: 'reference', field, line, column }, id);
    }
    // Who knows something is no relation, but moving the event changes when they learn it.
    // The same goes for the numbers between characters.
    for (const { id, field, target, line, column } of listRecordIds(from, index.config)) {
      add({ from, kind: 'reference', field, line, column }, id, { target });
    }
    for (const { id, line, column } of from.links) {
      add({ from, kind: 'link', line, column }, id);
    }
  }
  cache.set(index, dependents);
  return dependents;
}

/** Lists the entries that refer to the given ones, leaving out and then marking those seen. */
function findLayer(
  dependents: Dependents,
  targets: readonly IndexedEntry[],
  seen: Set<string>,
  distance: number,
): ImpactItem[] {
  const items = new Map<string, ImpactItem>();
  for (const via of targets) {
    for (const place of dependents.get(via.path) ?? []) {
      const { path } = place.from;
      const item = items.get(path);
      if (item) {
        if (item.via === via) {
          item.places.push(place);
        }
      } else if (!seen.has(path)) {
        items.set(path, { entry: place.from, distance, via, places: [place], more: 0 });
      }
    }
  }
  items.forEach((_, path) => seen.add(path));
  return [...items.values()];
}

function countMore(dependents: Dependents, items: ImpactItem[], seen: ReadonlySet<string>): void {
  for (const item of items) {
    item.more = new Set((dependents.get(item.entry.path) ?? [])
      .map(({ from }) => from.path).filter((path) => !seen.has(path))).size;
  }
}

/**
 * Follows references backwards, one layer at a time. Each entry appears once, in its nearest
 * layer, so relations that form a circle end even without a limit.
 */
export function findImpact(
  index: ProjectIndex,
  changed: IndexedEntry,
  depth: number,
): ImpactItem[][] {
  const dependents = mapDependents(index);
  const seen = new Set([changed.path]);
  const layers: ImpactItem[][] = [];
  let targets: readonly IndexedEntry[] = [changed];
  while (layers.length < depth) {
    const items = findLayer(dependents, targets, seen, layers.length + 1);
    if (!items.length) {
      return layers;
    }
    layers.push(items);
    targets = items.map(({ entry }) => entry);
  }
  countMore(dependents, layers.at(-1) ?? [], seen);
  return layers;
}

/** Shows one more layer behind a single entry. `seen` holds the paths that are already listed. */
export function expandImpact(
  index: ProjectIndex,
  { entry, distance }: ImpactItem,
  seen: ReadonlySet<string>,
): ImpactItem[] {
  const dependents = mapDependents(index);
  const listed = new Set(seen);
  const items = findLayer(dependents, [entry], listed, distance + 1);
  countMore(dependents, items, listed);
  return items;
}

/**
 * Finds places that name the entry without referring to it. They are only for review, because a
 * name in the text does not say who is meant. Names of one character are part of too many words.
 */
export function findUnlinkedMentions(index: ProjectIndex, entry: IndexedEntry): TextMention[] {
  const names = [entry.name, ...entry.aliases].filter((name) => [...name].length > 1);
  return findTextMentions(index.entries.filter(({ path }) => path !== entry.path),
    [...names, entry.id]).filter(({ place }) => place !== 'link');
}
