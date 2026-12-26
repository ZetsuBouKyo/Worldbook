import type { GraphGroup } from '../narrative/relation-graph';
import { connectBoxes, crossesBox, findBorder, findPart, surroundBoxes } from './graph-geometry';
import type { GraphBox, GraphPoint } from './graph-geometry';

/** Rings around a middle, or a place for everyone near those whom they know. */
export type GraphArrangement = 'rings' | 'force';

/** Places in pixels. Cards give their middle, and lines end at the border of their cards. */
export interface GraphLayout {
  width: number;
  height: number;
  /** Whether lines go around cards. Rings without frames keep them straight. */
  goesAround: boolean;
  cards: (GraphPoint & { path: string; frame?: string })[];
  /** Groups around their members, the larger ones first. */
  frames: (GraphBox & { path: string; frame?: string })[];
  /** Lines from an entry that is no character to those who only belong to it. */
  spokes: { path: string; way: GraphPoint[] }[];
  lines: {
    key: string;
    /** The two ends, with the bends between them. */
    way: GraphPoint[];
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
/** Room inside a frame, and the height of its name. */
export const FRAME = { pad: 18, title: 26 };
/** Room between what is inside a frame, and between frames and others outside. */
const INNER = { x: 64, y: 44 };
const OUTER = { x: 96, y: 64 };
const FORCE_STEPS = 160;
/** Two or more groups share a row up to this width. */
const ROW_WIDTH = 1400;
const ROUNDS = 3;
/** Comparisons after which cards keep their places. A clock would give other places every time. */
const MAX_WORK = 3e6;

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
  // This runs millions of times, so it allocates nothing and stops as soon as it can.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const x = node.x - a.x;
  const y = node.y - a.y;
  const along = x * dx + y * dy;
  if (along <= 0) {
    return false;
  }
  const length = dx * dx + dy * dy;
  const across = x * dy - y * dx;
  return along < length && across * across < 0.12 * length;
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
  for (const link of links) {
    cost += isBehind(node, link[0], link[1]) ? 4 : 0;
  }
  return cost;
}

/** Each distance starts a new ring, and takes as many as it needs. */
function splitRings(
  items: readonly { node: Node; distance: number }[], hasHub: boolean,
): Node[][] {
  const rings: Node[][] = hasHub ? [[]] : [];
  let last = hasHub ? 0 : -1;
  for (const { node, distance } of items) {
    if (distance !== last || rings.at(-1)!.length >= getCapacity(rings.length - 1)) {
      rings.push([]);
      last = distance;
    }
    rings.at(-1)!.push(node);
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

/** Rough width of a label at 12 pixels. Chinese characters are about twice as wide as others. */
export function measureLabel(text: string): number {
  return [...text].reduce((sum, letter) => sum + (letter > '\u2e7f' ? 12 : 7), 0);
}

const overlaps = (a: GraphBox, b: GraphBox) =>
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
  const items = group.characters.map(({ entry, distance }) =>
    ({ node: nodes.get(entry.path)!, distance }));
  const rings = splitRings(items, middle !== undefined).map((ring, radius) => {
    const free = radius && ring.length ? placeRing(ring, radius, placed) : [];
    placed.push(...ring);
    return { ring, free };
  });
  improve(rings, {
    nodes: placed,
    links: group.lines.map(({ ends: [a, b] }) => [nodes.get(a.path)!, nodes.get(b.path)!]),
  });

  return drawLines(group, getLabels, placed.map(({ path, x, y }) =>
    ({ path, x: x * STEP.x, y: y * STEP.y, ...CARD })), hub);
}

/** A card, or a frame with what is inside. Places count from the middle of the frame around it. */
interface Item extends GraphBox {
  path: string;
  children: Item[];
  parent?: Item;
}

/** Moves the start of the graph to zero, and draws the lines between everything that has a place. */
function drawLines(
  group: GraphGroup, getLabels: (key: string) => readonly string[],
  placed: readonly (GraphBox & { path: string })[], hub?: string, goesAround = false,
): GraphLayout {
  const frameOf = new Map([...group.characters, ...group.frames].flatMap(({ entry, frame }) =>
    frame ? [[entry.path, frame.path] as const] : []));
  const isFrame = new Set(group.frames.map(({ entry }) => entry.path));
  const left = Math.min(...placed.map(({ x, width }) => x - width / 2));
  const top = Math.min(...placed.map(({ y, height }) => y - height / 2));
  const boxes = new Map(placed.map((box) =>
    [box.path, { ...box, x: Math.round(box.x - left), y: Math.round(box.y - top) }]));
  const all = [...boxes.values()].map((box) => {
    const frame = frameOf.get(box.path);
    return { box, ...(frame === undefined ? {} : { frame }) };
  });
  const frames = all.filter(({ box }) => isFrame.has(box.path));
  const cards = all.filter(({ box }) => !isFrame.has(box.path));
  const frameBoxes = frames.map(({ box }) => box);
  // Rings without frames are chosen so that lines rarely need to go around a card.
  const obstacles = goesAround ? cards.map(({ box }) => box) : [];
  const connect = (a: string, b: string) =>
    connectBoxes(boxes.get(a)!, boxes.get(b)!, obstacles, frameBoxes, GAP);

  const taken: GraphBox[] = [
    ...cards.map(({ box: { x, y } }) => ({ x, y, ...CARD })), ...frameBoxes.map(getTitle)];
  const lines = group.lines.map(({ key, ends }) => {
    const way = connect(ends[0].path, ends[1].path);
    const labels = getLabels(key).map((text) => ({ text, width: measureLabel(text) + 6 }));
    for (const { text, width } of labels) {
      for (const part of LABEL_PARTS) {
        const label = findPart(way, part);
        const box = { ...label, width, height: LABEL_HEIGHT };
        if (!taken.some((other) => overlaps(box, other))) {
          taken.push(box);
          return { key, way, label: { ...label, text, width }, labels };
        }
      }
    }
    return { key, way, labels };
  });
  const bends = lines.flatMap(({ way }) => way);
  return {
    goesAround,
    width: Math.max(...all.map(({ box: { x, width } }) => x + width / 2), ...bends.map(({ x }) => x)),
    height: Math.max(
      ...all.map(({ box: { y, height } }) => y + height / 2), ...bends.map(({ y }) => y)),
    cards: cards.map(({ box: { path, x, y }, ...rest }) => ({ path, x, y, ...rest })),
    frames: frames.map(({ box: { path, x, y, width, height }, ...rest }) =>
      ({ path, x, y, width, height, ...rest })),
    lines,
    // A relation to the middle already shows a line at the same place.
    spokes: hub === undefined ? [] : group.characters.filter(({ entry, isMember }) => isMember &&
      !group.lines.some(({ ends }) => ends.includes(entry) && ends.some(({ path }) => path === hub)))
      .map(({ entry: { path } }) => ({ path, way: connect(hub, path) })),
  };
}

/** The place of the name of a frame, which labels leave free. */
const getTitle = ({ x, y, width, height }: GraphBox): GraphBox =>
  ({ x, y: y - height / 2 + (FRAME.title + 8) / 2, width, height: FRAME.title + 8 });

/** Puts what is inside a frame into rows, with those next to each other who have a line. */
function fillFrame(frame: Item, countLinks: (a: Item, b: Item) => number): void {
  const rest = [...frame.children].sort((a, b) =>
    Number(b.children.length > 0) - Number(a.children.length > 0));
  const sorted: Item[] = [];
  const near = new Map(rest.map((item) => [item, 0]));
  while (rest.length) {
    const next = rest.reduce((best, item) => near.get(item)! > near.get(best)! ? item : best);
    rest.splice(rest.indexOf(next), 1);
    sorted.push(next);
    // Those who know the last one come before those who know an earlier one.
    rest.forEach((item) => near.set(item, near.get(item)! / 2 + countLinks(item, next)));
  }
  const area = sorted.reduce((sum, { width, height }) =>
    sum + (width + INNER.x) * (height + INNER.y), 0);
  const limit = Math.max(Math.sqrt(area * 1.6), ...sorted.map(({ width }) => width + INNER.x));
  let [x, y, rowHeight] = [0, 0, 0];
  for (const item of sorted) {
    if (x > 0 && x + item.width + INNER.x > limit + 1) {
      [x, y, rowHeight] = [0, y + rowHeight + INNER.y, 0];
    }
    [item.x, item.y] = [x + item.width / 2, y + item.height / 2];
    x += item.width + INNER.x;
    rowHeight = Math.max(rowHeight, item.height);
  }
  const box = surroundBoxes(frame.children, FRAME.pad, FRAME.title);
  frame.children.forEach((item) => { [item.x, item.y] = [item.x - box.x, item.y - box.y]; });
  [frame.width, frame.height] = [box.width, box.height];
}

/** Spreads boxes of different sizes until none touch, and then moves them back together. */
function separate(items: readonly Item[]): void {
  const touches = (a: Item, b: Item) => a !== b &&
    Math.abs(a.x - b.x) * 2 < a.width + b.width + 2 * OUTER.x &&
    Math.abs(a.y - b.y) * 2 < a.height + b.height + 2 * OUTER.y;
  const isFree = (item: Item) => !items.some((other) => touches(item, other));
  for (let round = 0; round < 80 && !items.every(isFree); round++) {
    items.forEach((item) => { [item.x, item.y] = [item.x * 1.1, item.y * 1.1]; });
  }
  const byDistance = [...items].sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  for (let round = 0; round < 2; round++) {
    for (const item of byDistance) {
      const [x, y] = [item.x, item.y];
      for (let part = 0.98; part > 0; part -= 0.02) {
        const { x: lastX, y: lastY } = item;
        [item.x, item.y] = [x * part, y * part];
        if (!isFree(item)) {
          [item.x, item.y] = [lastX, lastY];
          break;
        }
      }
    }
  }
}

/**
 * Lets everyone push the others away and pulls those together who have a line. It starts from the
 * rings and takes a fixed number of steps, so equal data gives equal places.
 */
function placeByForce(items: readonly Item[], getLinks: (item: Item) => Iterable<[Item, number]>): void {
  // Cards are wider than high, so both directions have their own unit.
  const points = items.map((item, position) => ({
    x: item.x / STEP.x + position * 1e-3, y: item.y / STEP.y + position * 7e-4,
    size: (item.width / STEP.x + item.height / STEP.y) / 4, moveX: 0, moveY: 0,
  }));
  const places = new Map(items.map((item, position) => [item, position]));
  const links = items.flatMap((item, position) => [...getLinks(item)]
    .map(([other, count]) => [position, places.get(other)!, 1 + Math.log2(count)] as const)
    .filter(([a, b]) => a < b));
  const push = (a: (typeof points)[0], b: (typeof points)[0], getForce: (room: number) => number) => {
    const [dx, dy] = [a.x - b.x, a.y - b.y];
    const distance = Math.max(Math.hypot(dx, dy), 1e-6);
    const force = getForce(Math.max(distance - a.size - b.size, 0.15)) / distance;
    a.moveX += dx * force;
    a.moveY += dy * force;
    b.moveX -= dx * force;
    b.moveY -= dy * force;
  };
  for (let step = 0; step < FORCE_STEPS; step++) {
    points.forEach((a, position) => {
      for (let other = position + 1; other < points.length; other++) {
        push(a, points[other]!, (room) => 1 / room);
      }
    });
    links.forEach(([a, b, weight]) => push(points[a]!, points[b]!, (room) => -weight * room * room));
    const limit = 0.6 * (1 - step / FORCE_STEPS) + 0.01;
    for (const point of points) {
      const length = Math.hypot(point.moveX, point.moveY);
      const part = length ? Math.min(length * 0.1, limit) / length : 0;
      point.x += point.moveX * part;
      point.y += point.moveY * part;
      [point.moveX, point.moveY] = [0, 0];
    }
  }
  items.forEach((item, position) => {
    [item.x, item.y] = [points[position]!.x * STEP.x, points[position]!.y * STEP.y];
  });
  // Neighbors stay neighbors when boxes only move as far as they touch.
  for (let round = 0; round < 200; round++) {
    let hasMoved = false;
    items.forEach((a, position) => {
      for (let other = position + 1; other < items.length; other++) {
        const b = items[other]!;
        const overX = (a.width + b.width) / 2 + INNER.x - Math.abs(a.x - b.x);
        const overY = (a.height + b.height) / 2 + INNER.y - Math.abs(a.y - b.y);
        if (overX > 0.5 && overY > 0.5) {
          hasMoved = true;
          const [stepX, stepY] = overX * STEP.y < overY * STEP.x
            ? [a.x < b.x ? -overX / 2 : overX / 2, 0] : [0, a.y < b.y ? -overY / 2 : overY / 2];
          [a.x, a.y, b.x, b.y] = [a.x + stepX, a.y + stepY, b.x - stepX, b.y - stepY];
        }
      }
    });
    if (!hasMoved) {
      return;
    }
  }
  separate(items);
}

/** Swaps cards inside the same frame while that makes their lines shorter or clearer. */
function swapCards(
  cards: readonly Item[], links: readonly (readonly [Item, Item])[],
): void {
  const neighbors = new Map(cards.map((card) => [card, new Set<Item>()]));
  for (const [a, b] of links) {
    neighbors.get(a)?.add(b);
    neighbors.get(b)?.add(a);
  }
  let work = 0;
  const measure = (card: Item) => {
    let cost = 0;
    work += neighbors.get(card)!.size * cards.length;
    for (const other of neighbors.get(card)!) {
      const end = other.children.length ? findBorder(other, card) : other;
      cost += Math.hypot(card.x - end.x, card.y - end.y);
      // Most cards are far from the line, and this is asked very often.
      const [midX, midY] = [(card.x + end.x) / 2, (card.y + end.y) / 2];
      const roomX = Math.abs(card.x - end.x) / 2 + CARD.width / 2 + 4;
      const roomY = Math.abs(card.y - end.y) / 2 + CARD.height / 2 + 4;
      for (const box of cards) {
        if (Math.abs(box.x - midX) < roomX && Math.abs(box.y - midY) < roomY &&
            box !== card && box !== other && crossesBox(box, card, end, 4)) {
          cost += 160;
        }
      }
    }
    return cost;
  };
  const siblings = new Map<Item | undefined, Item[]>();
  for (const card of cards) {
    siblings.set(card.parent, [...(siblings.get(card.parent) ?? []), card]);
  }
  const swap = (a: Item, b: Item) => { [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y]; };
  for (let round = 0; round < ROUNDS; round++) {
    let hasChanged = false;
    for (const group of siblings.values()) {
      group.forEach((a, position) => group.slice(position + 1).forEach((b) => {
        if (work > MAX_WORK || !neighbors.get(a)!.size && !neighbors.get(b)!.size) {
          return;
        }
        const before = measure(a) + measure(b);
        swap(a, b);
        if (measure(a) + measure(b) < before - 1e-6) {
          hasChanged = true;
        } else {
          swap(a, b);
        }
      }));
    }
    if (!hasChanged) {
      break;
    }
  }
}

/** Arranges frames from the inside to the outside, and then everything else around the middle. */
function layOutFrames(
  group: GraphGroup, getLabels: (key: string) => readonly string[], hub: string | undefined,
  arrangement: GraphArrangement,
): GraphLayout {
  const items = new Map<string, Item>();
  const paths = [...group.frames, ...group.characters].map(({ entry }) => entry.path);
  // A folded middle is a card.
  for (const path of hub === undefined || paths.includes(hub) ? paths : [hub, ...paths]) {
    items.set(path, { path, x: 0, y: 0, ...CARD, children: [] });
  }
  for (const { entry, frame } of [...group.frames, ...group.characters]) {
    if (frame) {
      const [item, parent] = [items.get(entry.path)!, items.get(frame.path)!];
      item.parent = parent;
      parent.children.push(item);
    }
  }
  const links = group.lines.map(({ ends: [a, b] }) =>
    [items.get(a.path)!, items.get(b.path)!] as const);
  /** The item in the same frame that contains another one, or is it. */
  const climb = (item: Item, parent: Item | undefined): Item | undefined => {
    let step: Item | undefined = item;
    while (step && step.parent !== parent) {
      step = step.parent;
    }
    return step;
  };
  const listLinks = (parent?: Item) => {
    const counts = new Map<Item, Map<Item, number>>();
    for (const [first, second] of links) {
      const [a, b] = [climb(first, parent), climb(second, parent)];
      if (a && b && a !== b) {
        for (const [from, to] of [[a, b], [b, a]] as const) {
          const known = counts.get(from) ?? new Map<Item, number>();
          counts.set(from, known.set(to, (known.get(to) ?? 0) + 1));
        }
      }
    }
    return counts;
  };
  for (const { entry } of [...group.frames].reverse()) {
    const frame = items.get(entry.path)!;
    const counts = listLinks(frame);
    fillFrame(frame, (a, b) => counts.get(a)?.get(b) ?? 0);
  }

  const outer = [...items.values()].filter(({ parent }) => !parent);
  const counts = listLinks();
  const getWeight = (item: Item) => [...(counts.get(item)?.values() ?? [])]
    .reduce((sum, count) => sum + count, 0) + item.children.length;
  const middle = items.get(hub ?? '') ??
    outer.reduce((best, item) => getWeight(item) > getWeight(best) ? item : best);
  const distances = new Map([[middle, 0]]);
  for (const item of distances.keys()) {
    for (const other of counts.get(item)?.keys() ?? []) {
      if (!distances.has(other)) {
        distances.set(other, distances.get(item)! + 1);
      }
    }
  }
  const nodes = new Map(outer.map((item): [Item, Node] =>
    [item, { path: item.path, x: 0, y: 0, neighbors: [] }]));
  nodes.forEach((node, item) =>
    node.neighbors.push(...[...(counts.get(item)?.keys() ?? [])].map((other) => nodes.get(other)!)));
  const sorted = outer.map((item) => ({ item, distance: distances.get(item) ?? 1 }))
    .sort((a, b) => a.distance - b.distance);
  const placed: Node[] = [];
  const rings = splitRings(sorted.map(({ item, distance }) =>
    ({ node: nodes.get(item)!, distance })), false).map((ring, radius) => {
    const free = radius ? placeRing(ring, radius, placed) : [];
    placed.push(...ring);
    return { ring, free };
  });
  improve(rings, {
    nodes: placed,
    links: placed.flatMap((node) => node.neighbors.map((other): Link => [node, other])),
  });
  nodes.forEach(({ x, y }, item) => { [item.x, item.y] = [x * STEP.x, y * STEP.y]; });
  if (arrangement === 'force') {
    placeByForce(outer, (item) => counts.get(item) ?? []);
  } else {
    separate(outer);
  }

  // From here on, all places count from the same point. Larger frames come first.
  const frames = group.frames.map(({ entry }) => items.get(entry.path)!);
  for (const frame of frames) {
    frame.children.forEach((item) => { [item.x, item.y] = [item.x + frame.x, item.y + frame.y]; });
  }
  swapCards([...items.values()].filter(({ children }) => !children.length), links);
  return drawLines(group, getLabels, [...items.values()], hub, true);
}

/**
 * Places all groups, the largest first. `getLabels` offers texts for a line, the best one first,
 * of which the first that finds room is used.
 */
export function layOutGraph(
  groups: readonly GraphGroup[], getLabels: (key: string) => readonly string[], hub?: string,
  arrangement: GraphArrangement = 'rings',
): GraphLayout {
  // An entry without any character still shows itself.
  const parts = (groups.length || hub === undefined
    ? groups : [{ characters: [], lines: [], frames: [] }])
    .map((group) => group.frames.length || arrangement === 'force'
      ? layOutFrames(group, getLabels, hub, arrangement) : layOutGroup(group, getLabels, hub));
  const limit = Math.max(ROW_WIDTH, ...parts.map(({ width }) => width));
  const result: GraphLayout = {
    width: 0, height: 0, goesAround: parts.some(({ goesAround }) => goesAround),
    cards: [], frames: [], spokes: [], lines: [],
  };
  let [x, y, rowHeight] = [MARGIN, MARGIN, 0];
  for (const part of parts) {
    if (x > MARGIN && x + part.width > limit + MARGIN) {
      [x, y, rowHeight] = [MARGIN, y + rowHeight + STEP.y / 2, 0];
    }
    const move = <T extends GraphPoint>(point: T): T => ({ ...point, x: point.x + x, y: point.y + y });
    result.cards.push(...part.cards.map(move));
    result.frames.push(...part.frames.map(move));
    result.spokes.push(...part.spokes.map((spoke) => ({ ...spoke, way: spoke.way.map(move) })));
    result.lines.push(...part.lines.map(({ label, ...line }) => ({
      ...line, way: line.way.map(move), ...(label ? { label: move(label) } : {}),
    })));
    result.width = Math.max(result.width, x + part.width + MARGIN);
    result.height = Math.max(result.height, y + part.height + MARGIN);
    x += part.width + STEP.x / 2;
    rowHeight = Math.max(rowHeight, part.height);
  }
  return result;
}
