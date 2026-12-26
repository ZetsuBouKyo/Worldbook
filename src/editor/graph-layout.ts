import type { GraphGroup } from '../narrative/relation-graph';

export interface GraphPoint {
  x: number;
  y: number;
}

/** Places in pixels. Cards give their middle, and lines end at the border of their cards. */
export interface GraphLayout {
  width: number;
  height: number;
  cards: (GraphPoint & { path: string })[];
  /** Lines from an entry that is no character to those who only belong to it. */
  spokes: { path: string; from: GraphPoint; to: GraphPoint }[];
  lines: {
    key: string; from: GraphPoint; to: GraphPoint;
    /** Missing when no place along the line is free. */
    label?: GraphPoint & { text: string; width: number };
    /** Every text for the line, the best one first, for when the author moves a card. */
    labels: { text: string; width: number }[];
  }[];
}

export const CARD = { width: 140, height: 44 };
/** Room between a card and the end of a line. */
export const GAP = 3;
/**
 * Distance between two rings. Cards at least one step apart, counted in these units, never touch,
 * because (148/220)² + (52/120)² is less than 1.
 */
const STEP = { x: 220, y: 120 };
export const MARGIN = 20;
export const LABEL_HEIGHT = 18;
/** Where along a line its label can be, the best place first. */
export const LABEL_PARTS = [0.5, 0.4, 0.6, 0.3, 0.7];
/** Two or more groups share a row up to this width. */
const ROW_WIDTH = 1400;
const ROUNDS = 3;

interface Node {
  path: string;
  /** In units of `STEP`, from the middle of the group. */
  x: number;
  y: number;
  neighbors: Node[];
}

const getCapacity = (ring: number) =>
  ring ? Math.floor(Math.PI / Math.asin(1 / (2 * ring)) + 1e-9) : 1;

type Link = readonly [Node, Node];

/** Everything that already has a place. */
interface Placed {
  nodes: Node[];
  links: Link[];
}

/** Whether the line between two others would pass behind the card of a node. */
function isBehind(node: Node, a: Node, b: Node): boolean {
  if (node === a || node === b) {
    return false;
  }
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const [x, y] = [node.x - a.x, node.y - a.y];
  const length = dx * dx + dy * dy;
  const along = x * dx + y * dy;
  const across = x * dy - y * dx;
  return along > 0 && along < length && across * across < 0.12 * length;
}

/** Long lines are hard to follow, and a line behind another card seems to belong to it. */
function getCost(node: Node, { nodes, links }: Placed): number {
  let cost = 0;
  for (const other of node.neighbors) {
    cost += Math.hypot(node.x - other.x, node.y - other.y);
    for (const between of nodes) {
      cost += isBehind(between, node, other) ? 4 : 0;
    }
  }
  for (const [a, b] of links) {
    cost += isBehind(node, a, b) ? 4 : 0;
  }
  return cost;
}

/** Each distance starts a new ring, and takes as many as it needs. */
function splitRings(group: GraphGroup, nodes: ReadonlyMap<string, Node>, hasHub: boolean): Node[][] {
  const rings: Node[][] = hasHub ? [[]] : [];
  let last = hasHub ? 0 : -1;
  for (const { entry, distance } of group.characters) {
    if (distance !== last || rings.at(-1)!.length >= getCapacity(rings.length - 1)) {
      rings.push([]);
      last = distance;
    }
    rings.at(-1)!.push(nodes.get(entry.path)!);
  }
  return rings;
}

/**
 * Places a ring so that its characters are near those whom they know further inside. The first
 * ring is even. Further ones use any of their places, and return the free ones.
 */
function placeRing(ring: Node[], radius: number, placed: readonly Node[]): Node[] {
  const isPlaced = new Set(placed);
  const turn = (node: Node, angle: number) => {
    node.x = radius * Math.cos(angle);
    node.y = radius * Math.sin(angle);
  };
  const wanted = new Map(ring.map((node, position) => {
    const inner = node.neighbors.filter((other) => isPlaced.has(other) && (other.x || other.y));
    const [x, y] = [inner.reduce((sum, other) => sum + other.x, 0),
      inner.reduce((sum, other) => sum + other.y, 0)];
    return [node, Math.hypot(x, y) > 0.01
      ? (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)
      : 2 * Math.PI * position / ring.length];
  }));
  ring.sort((a, b) => wanted.get(a)! - wanted.get(b)!);
  const count = radius === 1 ? ring.length : getCapacity(radius);
  const free = new Set(Array.from({ length: count }, (_, position) => position));
  for (const node of ring) {
    const place = wanted.get(node)! / (2 * Math.PI) * count;
    const distance = (position: number) => {
      const steps = Math.abs(position - place);
      return Math.min(steps, count - steps);
    };
    const nearest = [...free].reduce((best, position) =>
      distance(position) < distance(best) - 1e-9 ? position : best);
    free.delete(nearest);
    turn(node, 2 * Math.PI * nearest / count);
  }
  return [...free].map((position) => {
    const node: Node = { path: '', x: 0, y: 0, neighbors: [] };
    turn(node, 2 * Math.PI * position / count);
    return node;
  });
}

/** Swaps places of one ring, including free ones, while that makes the lines clearer. */
function improve(rings: readonly { ring: Node[]; free: Node[] }[], placed: Placed): void {
  const swap = (a: Node, b: Node) => {
    [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y];
  };
  for (let round = 0; round < ROUNDS; round++) {
    let hasChanged = false;
    for (const { ring, free } of rings) {
      ring.forEach((a, position) => {
        for (const b of [...ring.slice(position + 1), ...free]) {
          const getBoth = () => getCost(a, placed) + (b.path ? getCost(b, placed) : 0);
          const before = getBoth();
          swap(a, b);
          if (getBoth() < before - 1e-9) {
            hasChanged = true;
          } else {
            swap(a, b);
          }
        }
      });
    }
    if (!hasChanged) {
      return;
    }
  }
}

/** Where the way from one card to another leaves the first one, with a little room. */
function leaveCard(from: GraphPoint, to: GraphPoint): GraphPoint {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const part = Math.min(
    dx ? (CARD.width / 2 + GAP) / Math.abs(dx) : Infinity,
    dy ? (CARD.height / 2 + GAP) / Math.abs(dy) : Infinity, 0.5);
  return { x: Math.round(from.x + dx * part), y: Math.round(from.y + dy * part) };
}

/** Rough width of a label at 12 pixels. Chinese characters are about twice as wide as others. */
export function measureLabel(text: string): number {
  return [...text].reduce((sum, letter) => sum + (letter > '\u2e7f' ? 12 : 7), 0);
}

type Box = GraphPoint & { width: number; height: number };

const overlaps = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) * 2 < a.width + b.width && Math.abs(a.y - b.y) * 2 < a.height + b.height;

/** Arranges the group around its middle, always in the same way for the same data. */
function layOutGroup(
  group: GraphGroup, getLabels: (key: string) => readonly string[], hub?: string,
): GraphLayout {
  const nodes = new Map(group.characters.map(({ entry: { path } }): [string, Node] =>
    [path, { path, x: 0, y: 0, neighbors: [] }]));
  const middle: Node | undefined = hub === undefined
    ? undefined : { path: hub, x: 0, y: 0, neighbors: [] };
  if (middle) {
    nodes.set(middle.path, middle);
  }
  for (const { ends: [a, b] } of group.lines) {
    nodes.get(a.path)!.neighbors.push(nodes.get(b.path)!);
    nodes.get(b.path)!.neighbors.push(nodes.get(a.path)!);
  }
  const placed: Node[] = middle ? [middle] : [];
  const rings = splitRings(group, nodes, middle !== undefined).map((ring, radius) => {
    const free = radius && ring.length ? placeRing(ring, radius, placed) : [];
    placed.push(...ring);
    return { ring, free };
  });
  improve(rings, {
    nodes: placed,
    links: group.lines.map(({ ends: [a, b] }) => [nodes.get(a.path)!, nodes.get(b.path)!]),
  });

  const places = new Map(placed.map(({ path, x, y }) => [path, { x: x * STEP.x, y: y * STEP.y }]));
  const all = [...places.values()];
  const left = Math.min(...all.map(({ x }) => x)) - CARD.width / 2;
  const top = Math.min(...all.map(({ y }) => y)) - CARD.height / 2;
  places.forEach((point, path) =>
    places.set(path, { x: Math.round(point.x - left), y: Math.round(point.y - top) }));
  const cards = [...places].map(([path, point]) => ({ path, ...point }));
  const connect = (a: string, b: string) => ({
    from: leaveCard(places.get(a)!, places.get(b)!), to: leaveCard(places.get(b)!, places.get(a)!),
  });

  const taken: Box[] = cards.map(({ x, y }) => ({ x, y, ...CARD }));
  const lines = group.lines.map(({ key, ends }) => {
    const { from, to } = connect(ends[0].path, ends[1].path);
    const labels = getLabels(key).map((text) => ({ text, width: measureLabel(text) + 6 }));
    for (const { text, width } of labels) {
      for (const part of LABEL_PARTS) {
        const label = {
          x: Math.round(from.x + (to.x - from.x) * part),
          y: Math.round(from.y + (to.y - from.y) * part),
        };
        const box = { ...label, width, height: LABEL_HEIGHT };
        if (!taken.some((other) => overlaps(box, other))) {
          taken.push(box);
          return { key, from, to, label: { ...label, text, width }, labels };
        }
      }
    }
    return { key, from, to, labels };
  });
  return {
    width: Math.max(...cards.map(({ x }) => x)) + CARD.width / 2,
    height: Math.max(...cards.map(({ y }) => y)) + CARD.height / 2,
    cards, lines,
    // A relation to the middle already shows a line at the same place.
    spokes: hub === undefined ? [] : group.characters.filter(({ entry, isMember }) => isMember &&
      !group.lines.some(({ ends }) => ends.includes(entry) && ends.some(({ path }) => path === hub)))
      .map(({ entry: { path } }) => ({ path, ...connect(hub, path) })),
  };
}

/**
 * Places all groups, the largest first. `getLabels` offers texts for a line, the best one first,
 * of which the first that finds room is used.
 */
export function layOutGraph(
  groups: readonly GraphGroup[], getLabels: (key: string) => readonly string[], hub?: string,
): GraphLayout {
  // An entry without any character still shows itself.
  const parts = (groups.length || hub === undefined ? groups : [{ characters: [], lines: [] }])
    .map((group) => layOutGroup(group, getLabels, hub));
  const limit = Math.max(ROW_WIDTH, ...parts.map(({ width }) => width));
  const result: GraphLayout = { width: 0, height: 0, cards: [], spokes: [], lines: [] };
  let [x, y, rowHeight] = [MARGIN, MARGIN, 0];
  for (const part of parts) {
    if (x > MARGIN && x + part.width > limit + MARGIN) {
      [x, y, rowHeight] = [MARGIN, y + rowHeight + STEP.y / 2, 0];
    }
    const move = <T extends GraphPoint>(point: T): T => ({ ...point, x: point.x + x, y: point.y + y });
    result.cards.push(...part.cards.map(move));
    result.spokes.push(...part.spokes.map((spoke) =>
      ({ ...spoke, from: move(spoke.from), to: move(spoke.to) })));
    result.lines.push(...part.lines.map(({ label, ...line }) => ({
      ...line, from: move(line.from), to: move(line.to), ...(label ? { label: move(label) } : {}),
    })));
    result.width = Math.max(result.width, x + part.width + MARGIN);
    result.height = Math.max(result.height, y + part.height + MARGIN);
    x += part.width + STEP.x / 2;
    rowHeight = Math.max(rowHeight, part.height);
  }
  return result;
}
