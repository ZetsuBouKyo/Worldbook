import type { IndexedEntry } from '../core/project-index';
import { follow, linkEntries } from './entry-graph';
import type { OrderLink } from './entry-graph';

export interface OpenedLoops {
  /** The links that still count for the order. */
  links: OrderLink[];
  /** The links from inside a loop back to its start. */
  skipped: OrderLink[];
  /** Marked entries through which no loop leads. */
  unused: IndexedEntry[];
}

/** Links of an entry to what only comes after it, because the story leads back to it. */
function findBackLinks(links: readonly OrderLink[], start: IndexedEntry): OrderLink[] {
  const later = follow(linkEntries(links).after, start, 'from');
  return links.filter(({ from, to }) => from === start && (to === start || later.has(to.path)));
}

/**
 * Leaves out what leads back to the marked starts, so that the rest has an order. Loops can lie
 * inside each other. The outer one has to be opened first, because opening the inner one would
 * also cut the way into it. It is the one that leaves the most other loops as they are.
 */
export function openLoops(
  links: readonly OrderLink[], starts: readonly IndexedEntry[],
): OpenedLoops {
  let rest = [...links];
  let open = [...starts];
  const skipped: OrderLink[] = [];
  for (;;) {
    const found = open.map((start) => ({ start, back: findBackLinks(rest, start) }))
      .filter(({ back }) => back.length);
    if (!found.length) {
      return { links: rest, skipped, unused: open };
    }
    const without = (back: readonly OrderLink[]) => {
      const isBack = new Set(back);
      return rest.filter((link) => !isBack.has(link));
    };
    // Loops that do not touch each other never disturb each other, so any order is right for them.
    const count = (back: readonly OrderLink[]) => {
      const left = without(back);
      return found.filter(({ start }) => findBackLinks(left, start).length).length;
    };
    const [best] = found.length === 1 ? found
      : found.map((item) => ({ ...item, left: count(item.back) })).sort((a, b) => b.left - a.left);
    skipped.push(...best!.back);
    rest = without(best!.back);
    open = open.filter((start) => start !== best!.start);
  }
}
