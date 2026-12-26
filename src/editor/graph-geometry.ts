export interface GraphPoint {
  x: number;
  y: number;
}

/** A card or frame, given by its middle. */
export interface GraphBox extends GraphPoint {
  width: number;
  height: number;
}

// The page of the graph contains the source of these functions, so that lines find their way again
// after the author moves a card. They may only use each other, and nothing else of this module.

/** Whether the way between two points touches a box or the given room around it. */
export function crossesBox(box: GraphBox, a: GraphPoint, b: GraphPoint, room: number): boolean {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const [halfX, halfY] = [box.width / 2 + room, box.height / 2 + room];
  let start = 0;
  let end = 1;
  if (Math.abs(dx) < 1e-9) {
    if (Math.abs(a.x - box.x) >= halfX) {
      return false;
    }
  } else {
    const middle = (box.x - a.x) / dx;
    const part = halfX / Math.abs(dx);
    start = Math.max(start, middle - part);
    end = Math.min(end, middle + part);
  }
  if (Math.abs(dy) < 1e-9) {
    if (Math.abs(a.y - box.y) >= halfY) {
      return false;
    }
  } else {
    const middle = (box.y - a.y) / dy;
    const part = halfY / Math.abs(dy);
    start = Math.max(start, middle - part);
    end = Math.min(end, middle + part);
  }
  return end - start > 1e-9;
}

/** Whether a frame surrounds another box. */
export function surrounds(frame: GraphBox, box: GraphBox): boolean {
  return frame.width > box.width && Math.abs(frame.x - box.x) < frame.width / 2 &&
    Math.abs(frame.y - box.y) < frame.height / 2;
}

/** The nearest point on the border of a frame, seen from inside or outside. */
export function findBorder(frame: GraphBox, { x, y }: GraphPoint): GraphPoint {
  const [halfX, halfY] = [frame.width / 2, frame.height / 2];
  const [dx, dy] = [x - frame.x, y - frame.y];
  if (Math.abs(dx) < halfX && Math.abs(dy) < halfY) {
    return halfX - Math.abs(dx) < halfY - Math.abs(dy)
      ? { x: frame.x + (dx < 0 ? -halfX : halfX), y } : { x, y: frame.y + (dy < 0 ? -halfY : halfY) };
  }
  // Away from the corners, a line is easier to tell from the border.
  const clamp = (value: number, half: number) =>
    Math.min(Math.max(half - 24, 0), Math.max(-Math.max(half - 24, 0), value));
  const [byX, byY] = [Math.abs(dx) - halfX, Math.abs(dy) - halfY];
  return byX > byY
    ? { x: frame.x + (dx < 0 ? -halfX : halfX), y: frame.y + clamp(dy, halfY) }
    : { x: frame.x + clamp(dx, halfX), y: frame.y + (dy < 0 ? -halfY : halfY) };
}

/**
 * Finds a short way from one point to another that goes around the boxes. Only boxes that really
 * are in the way count, so that most lines need a single step.
 */
export function findWay(
  from: GraphPoint, to: GraphPoint, boxes: readonly GraphBox[],
): GraphPoint[] | undefined {
  const room = 10;
  const near: GraphBox[] = [];
  let way: GraphPoint[] = [from, to];
  for (;;) {
    const hit = boxes.filter((box) => !near.includes(box) && way.some((point, position) =>
      position > 0 && crossesBox(box, way[position - 1]!, point, room - 2)));
    if (!hit.length) {
      return way;
    }
    near.push(...hit);
    if (near.length > 40) {
      return undefined;
    }
    const corners = near.flatMap(({ x, y, width, height }) =>
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sideX, sideY]) => ({
        x: x + sideX! * (width / 2 + room), y: y + sideY! * (height / 2 + room),
      }))).filter((point) => !near.some((box) => crossesBox(box, point, point, room - 2)));
    const points = [from, to, ...corners];
    const lengths = points.map((_, position) => position ? Infinity : 0);
    const previous = points.map(() => -1);
    const isDone = points.map(() => false);
    for (;;) {
      let next = -1;
      for (let position = 0; position < points.length; position++) {
        if (!isDone[position] && lengths[position]! < (next < 0 ? Infinity : lengths[next]!)) {
          next = position;
        }
      }
      if (next < 0) {
        return undefined;
      }
      if (next === 1) {
        break;
      }
      isDone[next] = true;
      for (let other = 1; other < points.length; other++) {
        // A small price for each bend keeps lines simple.
        const length = lengths[next]! + 12 +
          Math.hypot(points[other]!.x - points[next]!.x, points[other]!.y - points[next]!.y);
        if (!isDone[other] && length < lengths[other]! - 1e-6 &&
            !near.some((box) => crossesBox(box, points[next]!, points[other]!, room - 2))) {
          lengths[other] = length;
          previous[other] = next;
        }
      }
    }
    way = [];
    for (let step = 1; step >= 0; step = previous[step]!) {
      way.unshift(points[step]!);
    }
  }
}

/** Where the way to another point leaves a card or border, with a little room. */
export function leaveBox(
  from: GraphPoint, to: GraphPoint, halfX: number, halfY: number,
): GraphPoint {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const part = Math.min(
    dx ? halfX / Math.abs(dx) : Infinity, dy ? halfY / Math.abs(dy) : Infinity, 0.5);
  return { x: Math.round(from.x + dx * part), y: Math.round(from.y + dy * part) };
}

/**
 * Connects two boxes. Lines to a frame end at its border. They go around unrelated cards, and also
 * around unrelated frames unless that is much longer.
 */
export function connectBoxes(
  a: GraphBox, b: GraphBox, cards: readonly GraphBox[], frames: readonly GraphBox[], gap: number,
): GraphPoint[] {
  const [isFrameA, isFrameB] = [frames.includes(a), frames.includes(b)];
  const last = isFrameB ? findBorder(b, isFrameA && !surrounds(b, a) ? findBorder(a, b) : a) : b;
  const first = isFrameA ? findBorder(a, last) : a;
  const others = cards.filter((box) => box !== a && box !== b);
  const strangers = frames.filter((frame) => frame !== a && frame !== b &&
    !surrounds(frame, a) && !surrounds(frame, b));
  const measure = (way: readonly GraphPoint[]) => way.reduce((sum, point, position) =>
    position ? sum + Math.hypot(point.x - way[position - 1]!.x, point.y - way[position - 1]!.y) : 0, 0);
  const short = cards.length ? findWay(first, last, others) : undefined;
  const around = strangers.length ? findWay(first, last, [...others, ...strangers]) : undefined;
  const way = around && measure(around) < 2.5 * measure(short ?? around) + 200
    ? around : short ?? [first, last];
  const leave = (box: GraphBox, isFrame: boolean, from: GraphPoint, to: GraphPoint) =>
    leaveBox(from, to, isFrame ? gap : box.width / 2 + gap, isFrame ? gap : box.height / 2 + gap);
  return [
    leave(a, isFrameA, first, way[1]!), ...way.slice(1, -1),
    leave(b, isFrameB, last, way.at(-2)!),
  ];
}

/** The point at a part of the way, such as 0.5 for the middle. */
export function findPart(way: readonly GraphPoint[], part: number): GraphPoint {
  const lengths = way.map((point, position) => position
    ? Math.hypot(point.x - way[position - 1]!.x, point.y - way[position - 1]!.y) : 0);
  let rest = lengths.reduce((sum, length) => sum + length, 0) * part;
  for (let position = 1; position < way.length; position++) {
    const length = lengths[position]!;
    if (rest <= length || position === way.length - 1) {
      const [a, b] = [way[position - 1]!, way[position]!];
      const share = length ? rest / length : 0;
      return { x: Math.round(a.x + (b.x - a.x) * share), y: Math.round(a.y + (b.y - a.y) * share) };
    }
    rest -= length;
  }
  return way[0]!;
}

/** The frame around what is inside, with room for its name at the top. */
export function surroundBoxes(
  boxes: readonly GraphBox[], pad: number, title: number,
): GraphBox {
  const left = Math.min(...boxes.map(({ x, width }) => x - width / 2)) - pad;
  const right = Math.max(...boxes.map(({ x, width }) => x + width / 2)) + pad;
  const top = Math.min(...boxes.map(({ y, height }) => y - height / 2)) - pad - title;
  const bottom = Math.max(...boxes.map(({ y, height }) => y + height / 2)) + pad;
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

/** Everything that the page needs, as text of a script. */
export const GEOMETRY_SCRIPT = [
  crossesBox, surrounds, findBorder, findWay, leaveBox, connectBoxes, findPart, surroundBoxes,
].map(String).join('\n');
