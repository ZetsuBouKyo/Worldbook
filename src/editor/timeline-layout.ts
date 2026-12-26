import type { TimelineGroup } from '../narrative/event-timeline';

/** Positions count in cards from the left, to the middle of the card, and in rows from the top. */
export interface LayoutPoint {
  x: number;
  row: number;
}

export interface TimelineLayout {
  width: number;
  rows: number;
  cards: (LayoutPoint & { path: string })[];
  /** Each line goes through every row between its two cards, beside the cards of that row. */
  lines: { from: string; to: string; points: LayoutPoint[]; isBranch?: true }[];
  /** Lines from the end of a loop up to its start. They run beside all cards, at their own `x`. */
  loops: { from: string; to: string; start: LayoutPoint; end: LayoutPoint; x: number }[];
}

interface Node {
  path?: string;
  row: number;
  x: number;
  parents: Node[];
  children: Node[];
}

/** A line needs less room than a card. */
const LINE_WIDTH = 0.15;
/** Room beside the cards for each line of a loop. */
const LOOP_WIDTH = 0.12;
const ROUNDS = 4;

const getWidth = ({ path }: Node) => path === undefined ? LINE_WIDTH : 1;
const average = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Sorts each row by the places of its neighbors, which avoids most crossings. */
function sortRows(rows: Node[][]): void {
  const sort = (row: Node[], neighbors: (node: Node) => Node[]) => {
    const wanted = new Map(row.map((node) => {
      const near = neighbors(node);
      return [node, near.length ? average(near.map(({ x }) => x)) : node.x];
    }));
    row.sort((a, b) => wanted.get(a)! - wanted.get(b)!);
    row.forEach((node, position) => { node.x = position; });
  };
  rows.forEach((row) => row.forEach((node, position) => { node.x = position; }));
  for (let round = 0; round < ROUNDS; round++) {
    rows.slice(1).forEach((row) => sort(row, ({ parents }) => parents));
    rows.slice(0, -1).reverse().forEach((row) => sort(row, ({ children }) => children));
  }
}

/** Places each node below its parents, as far as its neighbors in the row leave room. */
function placeRow(row: Node[]): void {
  let right = 0;
  const wanted = row.map(({ parents }) =>
    parents.length ? average(parents.map(({ x }) => x)) : undefined);
  row.forEach((node, position) => {
    const half = getWidth(node) / 2;
    node.x = Math.max(right + half, wanted[position] ?? 0);
    right = node.x + half;
  });
  const excess = average(row.map(({ x }, position) => x - (wanted[position] ?? x)));
  const first = row[0]!;
  const shift = Math.min(excess, first.x - getWidth(first) / 2);
  row.forEach((node) => { node.x -= shift; });
}

export function layOutGroup({ layers, links, loops }: TimelineGroup): TimelineLayout {
  const nodes = new Map<string, Node>();
  const rows = layers.map((layer, row) => layer.map(({ path }) => {
    const node: Node = { path, row, x: 0, parents: [], children: [] };
    nodes.set(path, node);
    return node;
  }));
  // Lines from the same card share their way until they turn to their own ends.
  const shared = new Map<Node, Node[]>();
  const ways = links.map(({ earlier, later, isBranch }) => {
    const start = nodes.get(earlier.path)!;
    const end = nodes.get(later.path)!;
    const passed = shared.get(start) ?? [];
    shared.set(start, passed);
    while (start.row + passed.length + 1 < end.row) {
      const last = passed.at(-1) ?? start;
      const node: Node = { row: last.row + 1, x: 0, parents: [last], children: [] };
      last.children.push(node);
      rows[node.row]!.push(node);
      passed.push(node);
    }
    const way = [start, ...passed.slice(0, end.row - start.row - 1), end];
    const last = way.at(-2)!;
    end.parents.push(last);
    last.children.push(end);
    return { from: earlier.path, to: later.path, way, ...(isBranch ? { isBranch } : {}) };
  });
  sortRows(rows);
  rows.forEach(placeRow);
  const point = ({ x, row }: Node): LayoutPoint => ({ x: Math.round(x * 1000) / 1000, row });
  const width = rows.map((row) => row.at(-1)!)
    .reduce((widest, last) => Math.max(widest, last.x + getWidth(last) / 2), 0);
  return {
    width: width + loops.length * LOOP_WIDTH,
    rows: rows.length,
    cards: [...nodes].map(([path, node]) => ({ path, ...point(node) })),
    lines: ways.map(({ way, ...line }) => ({ ...line, points: way.map(point) })),
    loops: loops.map(({ earlier, later }, position) => ({
      from: earlier.path, to: later.path, start: point(nodes.get(earlier.path)!),
      end: point(nodes.get(later.path)!), x: width + (position + 0.5) * LOOP_WIDTH,
    })),
  };
}
