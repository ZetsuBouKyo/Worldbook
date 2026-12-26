import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import { GEOMETRY_SCRIPT } from './graph-geometry';
import { CARD, FRAME, GAP, LABEL_HEIGHT, LABEL_PARTS, MARGIN } from './graph-layout';
import type { GraphArrangement, GraphLayout } from './graph-layout';

/** What decides the middle: the open file, an entry that the author chose, or nothing. */
export type GraphMode = 'follow' | 'entry' | 'project';

/** A row opens its file, or selects a line of the graph. */
export interface GraphRow {
  text: string;
  note: string;
  path?: string;
  line?: string;
}

/** Shown below the graph for the selected card or line. */
export interface GraphDetails {
  title: string;
  path?: string;
  line?: string;
  canCenter?: true;
  rows: GraphRow[];
}

/** Sent to the page whenever something that it shows changes. All text is already translated. */
export interface GraphContent {
  /** Shown instead of the graph. */
  notice: string;
  summary: string;
  /** Says why a choice was dropped. */
  message: string;
  mode: GraphMode;
  /** Names of the middle and the story position, or empty. */
  center: string;
  position: string;
  /** Whether another middle was shown before or after this one. */
  canGoBack: boolean;
  canGoForward: boolean;
  /** Whether the project has a type that can be a story position. */
  hasPositions: boolean;
  isWide: boolean;
  showsAll: boolean;
  /** Paths of the middle and of the open file, or empty. */
  middle: string;
  current: string;
  /** Whether the whole project can be drawn with frames, and whether it is. */
  canFrame: boolean;
  hasFrames: boolean;
  arrangement: GraphArrangement;
  /** Categories that the author can choose. Empty when the project uses none. */
  categories: { name: string; label: string }[];
  category: string;
  /**
   * Only an entry that is no character shows its type. The tag names groups that are not drawn
   * around the card. A folded group can be opened again.
   */
  cards: { path: string; label: string; type?: string; tag?: string; isFolded?: true }[];
  /** Groups around their members. The note says what is left out. */
  frames: { path: string; label: string; type: string; note: string }[];
  lines: {
    key: string; text: string; ends: string[]; style: 'solid' | 'dashed' | 'faint';
    /** All of it belongs to members that are hidden inside a folded group. */
    isInner: boolean;
    toFirst: boolean; toSecond: boolean;
  }[];
  layout?: GraphLayout;
  /** Relations that cannot be drawn. */
  broken: GraphRow[];
  details?: GraphDetails;
}

const STYLE = `
body { position: fixed; inset: 0; display: flex; flex-direction: column; margin: 0; padding: 0; }
[hidden] { display: none !important; }
#bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px;
  padding: 8px 16px; border-bottom: 1px solid var(--vscode-panel-border); }
label, .group { display: flex; align-items: center; gap: 6px; min-width: 0; }
select, .button { font: inherit; padding: 2px 8px; border-radius: 2px;
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-dropdown-border, transparent)); }
select { padding: 2px 4px; color: var(--vscode-dropdown-foreground);
  background: var(--vscode-dropdown-background); }
.button { cursor: pointer; color: var(--vscode-button-secondaryForeground);
  background: var(--vscode-button-secondaryBackground); max-width: 220px; overflow: hidden;
  white-space: nowrap; text-overflow: ellipsis; }
.button:hover { background: var(--vscode-button-secondaryHoverBackground); }
.step { display: flex; padding: 3px 5px; }
.step svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.3;
  stroke-linecap: round; stroke-linejoin: round; }
.step[aria-disabled=true] { opacity: 0.4; cursor: default; }
#summary, #message { flex-basis: 100%; margin: 0; }
#summary, .note, .type { color: var(--vscode-descriptionForeground); }
#view, #notice { flex: 1; min-height: 0; margin: 0; }
#view { overflow: auto; container-type: size; cursor: grab; }
#view.dragging, #view.dragging * { cursor: grabbing; }
/* With half a view of free space on each side, any part of the graph can be dragged to the center. */
#space { width: max-content; padding: 50cqh 50cqw; }
#notice { padding: 16px; color: var(--vscode-descriptionForeground); }
#graph { position: relative; user-select: none; }
#graph svg { position: absolute; inset: 0; overflow: visible; }
.line { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1.5; }
.dashed .line { stroke-dasharray: 6 4; }
.faint .line { stroke-dasharray: 2 4; }
.relation .tip { stroke-dasharray: none; }
.faint { opacity: 0.6; }
.inner .line { stroke-width: 3; opacity: 0.55; }
.spoke { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1; opacity: 0.35; }
.hit { fill: none; stroke: transparent; stroke-width: 14; }
.relation { cursor: pointer; }
.relation text { font-size: 12px; text-anchor: middle; dominant-baseline: central;
  fill: var(--vscode-foreground); }
.relation rect { fill: var(--vscode-editor-background); }
.relation:hover .line, .relation.near .line { stroke: var(--vscode-focusBorder); }
.relation.near { opacity: 1; }
.relation.selected .line { stroke: var(--vscode-focusBorder); stroke-width: 3; }
.card { position: absolute; box-sizing: border-box; width: ${CARD.width}px;
  height: ${CARD.height}px; padding: 3px 8px; overflow: hidden; display: flex;
  flex-direction: column; justify-content: center; font: inherit; font-size: 13px;
  line-height: 17px; text-align: center; cursor: pointer; color: var(--vscode-foreground);
  background: var(--vscode-editorWidget-background); border-radius: 4px;
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-descriptionForeground)); }
.card.moving { z-index: 1; }
.card:hover { background: var(--vscode-list-hoverBackground); }
.card.hub { border-radius: 22px; }
.card.middle { border-width: 2px; font-weight: bold; }
.card.current { background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground); }
.card.current .type { color: inherit; }
.card.selected { border: 2px solid var(--vscode-focusBorder); }
.label { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.hub .label, .tagged .label { -webkit-line-clamp: 1; }
.tag { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.frame { position: absolute; box-sizing: border-box; border-radius: 10px;
  border: 1.5px solid var(--vscode-contrastBorder, var(--vscode-descriptionForeground)); }
.frame::before { content: ''; position: absolute; inset: 0; border-radius: 9px; opacity: 0.05;
  background: var(--vscode-foreground); }
.frame.near, .frame.selected { border-color: var(--vscode-focusBorder); }
.frame.selected { border-width: 3px; }
.title { position: absolute; box-sizing: border-box; height: ${FRAME.title}px; display: flex;
  align-items: center; gap: 2px; padding-right: 6px; }
.title.moving { z-index: 1; }
.title button { font: inherit; font-size: 13px; line-height: 18px; border: 0; border-radius: 3px;
  padding: 1px 5px; cursor: pointer; overflow: hidden; white-space: nowrap;
  text-overflow: ellipsis; color: var(--vscode-foreground);
  background: var(--vscode-editor-background); }
.title button:hover, .fold:hover { background: var(--vscode-list-hoverBackground); }
.title .name { font-weight: bold; min-width: 0; }
.title.current .name { background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground); }
.title .type { flex: none; }
.title .type, .title .fold { white-space: nowrap; }
.title .type { flex-shrink: 2; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.fold { flex: none; }
.card + .fold { position: absolute; z-index: 1; width: 20px; height: 20px; padding: 0; font: inherit;
  font-size: 12px; line-height: 18px; cursor: pointer; border-radius: 10px;
  color: var(--vscode-foreground); background: var(--vscode-editorWidget-background);
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-descriptionForeground)); }
.type { font-size: 11px; font-weight: normal; line-height: 14px; }
#pane { flex: none; max-height: 42%; overflow: auto; padding: 4px 16px 10px;
  border-top: 1px solid var(--vscode-panel-border); }
#details .group { margin: 6px 0; flex-wrap: wrap; }
h2 { font-size: 1.05em; margin: 0; }
ul { list-style: none; margin: 0; padding: 0; }
.row { display: block; width: 100%; padding: 3px 6px; border: 0; font: inherit; text-align: left;
  cursor: pointer; color: var(--vscode-foreground); background: none; overflow-wrap: anywhere; }
.row:hover { background: var(--vscode-list-hoverBackground); }
.row[aria-current] { font-weight: bold; }
.row .note { display: block; font-size: 12px; }
summary { cursor: pointer; padding: 4px 0; }
button:focus-visible, select:focus-visible, summary:focus-visible, #view:focus-visible {
  outline: 2px solid var(--vscode-focusBorder); outline-offset: -2px; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const ids = ['back', 'forward', 'mode', 'middle', 'position', 'noPosition', 'wide', 'all', 'allLabel', 'positionGroup',
  'frames', 'arrangement', 'category',
  'summary', 'message', 'view', 'graph', 'notice', 'pane', 'details', 'list', 'listTitle', 'rows',
  'broken', 'brokenTitle', 'brokenRows', 'smaller', 'larger', 'fit', 'reset',
  'zoom'];
const page = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const texts = document.body.dataset;
const SVG = 'http://www.w3.org/2000/svg';
// VS Code discards the page while it is hidden, but keeps this state.
const saved = vscode.getState() || { left: 0, top: 0, zoom: 1, middle: undefined, isListOpen: false };
// Cards that the author moved, by the middle and then by their path.
saved.moves ||= {};
let drawn = '';
let listed = '';
let isRestored = false;
let data;
/** What is drawn, and the part of the plane that it covers. */
let scene;
let frame = { left: 0, top: 0, width: 0, height: 0 };

const send = (action, value) => vscode.postMessage({ action, value });
const save = () => vscode.setState(saved);

function add(parent, tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  parent.append(element);
  return element;
}

function addShape(parent, tag, className, attributes) {
  const shape = document.createElementNS(SVG, tag);
  shape.setAttribute('class', className);
  setAll(shape, attributes);
  parent.append(shape);
  return shape;
}

/** Two short strokes that end at a point, coming from another one. */
function drawTip(point, from) {
  const angle = Math.atan2(point.y - from.y, point.x - from.x);
  const at = (turn) => (point.x - 9 * Math.cos(angle + turn)).toFixed(1) + ' ' +
    (point.y - 9 * Math.sin(angle + turn)).toFixed(1);
  return 'M' + at(0.45) + 'L' + point.x + ' ' + point.y + 'L' + at(-0.45);
}

${GEOMETRY_SCRIPT}

const setAll = (shape, attributes) =>
  Object.entries(attributes).forEach(([name, value]) => shape.setAttribute(name, value));

function addFold(parent, path, isFolded) {
  const button = add(parent, 'button', 'fold', isFolded ? '+' : '−');
  button.title = isFolded ? texts.unfold : texts.fold;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', !isFolded);
  button.dataset.fold = path;
  button.addEventListener('click', () => send(isFolded ? 'unfold' : 'fold', path));
  return button;
}

/** Names the picture. Another middle or arrangement has other places. */
const getView = ({ mode, middle, arrangement, hasFrames }) => mode === 'project'
  ? 'project ' + arrangement + (hasFrames ? ' frames' : '') : middle;

function draw({ layout, cards, frames, lines, middle }) {
  page.graph.replaceChildren();
  scene = undefined;
  if (!layout) {
    return;
  }
  // Frames lie below the lines, and their names above. Larger ones come first.
  const byPath = new Map(frames.map((item) => [item.path, item]));
  const groups = layout.frames.map(({ path, frame }) =>
    ({ path, frame, border: add(page.graph, 'div', 'frame') }));
  const svg = addShape(page.graph, 'svg', '', { 'aria-hidden': 'true' });
  const spokes = layout.spokes.map(({ path }) =>
    ({ path, shape: addShape(svg, 'path', 'spoke', {}) }));
  const byKey = new Map(lines.map((line) => [line.key, line]));
  const relations = layout.lines.map(({ key, label, labels }) => {
    const { style, isInner, text, ends, toFirst, toSecond } = byKey.get(key);
    const group = addShape(svg, 'g', 'relation ' + style + (isInner ? ' inner' : ''), {});
    group.dataset.key = key;
    group.dataset.ends = JSON.stringify(ends);
    addShape(group, 'title', '', {}).textContent = text;
    const [hit, line, tip] = ['hit', 'line', 'line tip'].map((name) =>
      addShape(group, 'path', name, {}));
    group.addEventListener('click', () => send('line', key));
    return { group, hit, line, tip, ends, toFirst, toSecond, label, labels };
  });
  // Labels come last, so that no line crosses them.
  relations.forEach((relation) => {
    const { group } = relation;
    const last = addShape(svg, 'g', group.getAttribute('class'), {});
    Object.assign(last.dataset, group.dataset);
    relation.back = addShape(last, 'rect', '', {});
    relation.words = addShape(last, 'text', '', {});
    relation.last = last;
    last.addEventListener('click', () => send('line', group.dataset.key));
  });
  const places = new Map(layout.cards.map(({ path, x, y }) => [path, { x, y }]));
  // Moved cards keep their place around the middle when others are added.
  const start = [...layout.cards, ...layout.frames].find(({ path }) => path === middle);
  const { x: startX, y: startY } = start || places.get(cards[0].path);
  const anchor = { x: startX, y: startY };
  const moved = new Set();
  const view = getView(data);
  Object.entries(saved.moves[view] || {}).forEach(([path, { x, y }]) => {
    if (places.has(path)) {
      places.set(path, { x: anchor.x + x, y: anchor.y + y });
      moved.add(path);
    }
  });
  groups.forEach((group) => {
    const { label, type, note } = byPath.get(group.path);
    group.title = add(page.graph, 'div', 'title');
    group.title.dataset.path = group.path;
    addFold(group.title, group.path, false);
    const name = add(group.title, 'button', 'name', label);
    name.title = label;
    name.addEventListener('click', () => send('card', group.path));
    add(group.title, 'span', 'type', [type, note].filter(Boolean).join(' · ')).title = note;
  });
  const folds = new Map();
  const elements = new Map(cards.map(({ path, label, type, tag, isFolded }) => {
    const card = add(page.graph, 'button', 'card');
    card.classList.toggle('hub', type !== undefined);
    card.classList.toggle('tagged', !!tag);
    card.classList.toggle('middle', path === middle);
    card.dataset.path = path;
    const small = [type, tag].filter(Boolean).join(' · ');
    card.title = [label, small].filter(Boolean).join('\\n');
    add(card, 'span', 'label', label);
    if (small) {
      add(card, 'span', 'type tag', small);
    }
    card.addEventListener('click', () => send('card', path));
    if (isFolded) {
      folds.set(path, addFold(page.graph, path, true));
    }
    return [path, card];
  }));
  const frameOf = new Map([...layout.cards, ...layout.frames].map(({ path, frame }) => [path, frame]));
  scene = { svg, spokes, relations, places, anchor, moved, elements, middle, view, groups, frameOf, folds,
    boxes: new Map() };
  surround();
  setFrame();
  arrange();
}

/** Fits every frame around its members, from the inside to the outside. */
function surround() {
  const { places, boxes, groups, frameOf } = scene;
  boxes.clear();
  places.forEach(({ x, y }, path) =>
    boxes.set(path, { x, y, width: ${CARD.width}, height: ${CARD.height} }));
  [...groups].reverse().forEach(({ path }) => boxes.set(path, surroundBoxes(
    [...boxes].filter(([inside]) => frameOf.get(inside) === path).map(([, box]) => box),
    ${FRAME.pad}, ${FRAME.title})));
}

/** Everything inside a frame, or only the card itself. */
function listInside(path) {
  const isInside = (item) => item === path || item !== undefined && isInside(scene.frameOf.get(item));
  return [...scene.places.keys()].filter(isInside);
}

/** Makes room for every card, wherever it was moved. */
function setFrame() {
  const all = [...scene.boxes.values()];
  const { layout } = data;
  const left = Math.min(0, ...all.map(({ x, width }) => x - width / 2 - ${MARGIN}));
  const top = Math.min(0, ...all.map(({ y, height }) => y - height / 2 - ${MARGIN}));
  const width = Math.max(layout.width, ...all.map(({ x, width }) => x + width / 2 + ${MARGIN})) - left;
  const height = Math.max(layout.height, ...all.map(({ y, height }) => y + height / 2 + ${MARGIN})) - top;
  frame = { left, top, width, height };
  page.graph.style.width = width + 'px';
  page.graph.style.height = height + 'px';
  setAll(scene.svg, { width, height, viewBox: [left, top, width, height].join(' ') });
  scene.elements.forEach((card, path) => placeCard(path));
  placeFrames();
  page.reset.hidden = !scene.moved.size;
}

function placeCard(path) {
  const { x, y } = scene.places.get(path);
  const { style } = scene.elements.get(path);
  style.left = x - ${CARD.width / 2} - frame.left + 'px';
  style.top = y - ${CARD.height / 2} - frame.top + 'px';
  const fold = scene.folds.get(path);
  if (fold) {
    fold.style.left = x + ${CARD.width / 2 - 14} - frame.left + 'px';
    fold.style.top = y - ${CARD.height / 2 + 8} - frame.top + 'px';
  }
}

function placeFrames() {
  scene.groups.forEach(({ path, border, title }) => {
    const { x, y, width, height } = scene.boxes.get(path);
    const [left, top] = [x - width / 2 - frame.left, y - height / 2 - frame.top];
    Object.assign(border.style, { left: left + 'px', top: top + 'px',
      width: width + 'px', height: height + 'px' });
    Object.assign(title.style, { left: left + 8 + 'px', top: top + 5 + 'px',
      maxWidth: width - 14 + 'px' });
  });
}

/** Draws all lines between the cards, or only those of the given ones. */
function arrange(only) {
  const { spokes, relations, places, moved, middle, boxes, groups } = scene;
  const frames = groups.map(({ path }) => boxes.get(path));
  const { goesAround } = data.layout;
  const cards = goesAround ? [...places.keys()].map((path) => boxes.get(path)) : [];
  const connect = (a, b) => connectBoxes(boxes.get(a), boxes.get(b), cards, frames, ${GAP});
  const trace = (way) => 'M' + way.map(({ x, y }) => x + ' ' + y).join('L');
  spokes.forEach(({ path, shape }) => shape.setAttribute('d', trace(connect(middle, path))));
  // A line that goes around cards can change with any of them.
  const isMoved = ({ ends }) => ends.some((path) => moved.has(path)) || goesAround && moved.size > 0;
  const changed = relations.filter(({ ends }) => !only || ends.some((path) => only.has(path)))
    // Labels that can stay where they were have the first choice.
    .sort((a, b) => isMoved(a) - isMoved(b));
  changed.forEach((relation) => { relation.box = undefined; });
  const taken = [...places.values()].map(({ x, y }) =>
    ({ x, y, width: ${CARD.width}, height: ${CARD.height} }));
  taken.push(...frames.map(({ x, y, width, height }) =>
    ({ x, y: y - height / 2 + ${(FRAME.title + 8) / 2}, width, height: ${FRAME.title + 8} })));
  taken.push(...relations.flatMap(({ box }) => box ? [box] : []));
  const isFree = (box) => !taken.some((other) =>
    Math.abs(box.x - other.x) * 2 < box.width + other.width &&
    Math.abs(box.y - other.y) * 2 < box.height + other.height);
  changed.forEach((relation) => {
    const { hit, line, tip, last, back, words, ends, toFirst, toSecond, label, labels } = relation;
    const way = connect(...ends);
    hit.setAttribute('d', trace(way));
    line.setAttribute('d', trace(way));
    tip.setAttribute('d', (toFirst ? drawTip(way[0], way[1]) : '') +
      (toSecond ? drawTip(way.at(-1), way.at(-2)) : ''));
    const choices = labels.flatMap((item) => ${JSON.stringify(LABEL_PARTS)}.map((part) =>
      ({ ...item, ...findPart(way, part) })));
    const box = (label && !isMoved(relation) ? [label, ...choices] : choices)
      .map((item) => ({ ...item, height: ${LABEL_HEIGHT} })).find(isFree);
    last.toggleAttribute('hidden', !box);
    if (box) {
      relation.box = box;
      taken.push(box);
      setAll(back, { x: box.x - box.width / 2, y: box.y - 8, width: box.width, height: 16 });
      setAll(words, { x: box.x, y: box.y });
      words.textContent = box.text;
    }
  });
}

/** Moves a card, or a frame with everyone inside, until the panel is closed. */
function moveCard(path, x, y) {
  const { places, moved, anchor, view, boxes, frameOf } = scene;
  const from = boxes.get(path);
  const [stepX, stepY] = [Math.round(x - from.x), Math.round(y - from.y)];
  const inside = listInside(path);
  inside.forEach((item) => {
    const place = places.get(item);
    const next = { x: place.x + stepX, y: place.y + stepY };
    places.set(item, next);
    moved.add(item);
    (saved.moves[view] ||= {})[item] = { x: next.x - anchor.x, y: next.y - anchor.y };
    placeCard(item);
  });
  surround();
  placeFrames();
  // The frames around change as well, and with them the lines that end there.
  const changed = new Set(inside);
  inside.forEach((item) => {
    for (let step = frameOf.get(item); step !== undefined; step = frameOf.get(step)) {
      changed.add(step);
    }
  });
  arrange(changed);
}

/** Settles the graph after a card was moved, without moving what is visible. */
function settle() {
  const { left, top } = frame;
  setFrame();
  arrange();
  page.view.scrollLeft += (left - frame.left) * saved.zoom;
  page.view.scrollTop += (top - frame.top) * saved.zoom;
  save();
}

/** The place in the graph under the pointer. */
function findPoint({ clientX, clientY }) {
  const { view } = page;
  const box = view.getBoundingClientRect();
  return {
    x: (view.scrollLeft + clientX - box.left - view.clientWidth / 2) / saved.zoom + frame.left,
    y: (view.scrollTop + clientY - box.top - view.clientHeight / 2) / saved.zoom + frame.top,
  };
}

function addRows(list, rows) {
  list.replaceChildren(...rows.map(({ text, note, path, line }) => {
    const item = document.createElement('li');
    const row = add(item, 'button', 'row', text);
    if (note) {
      add(row, 'span', 'note', note);
    }
    if (line) {
      row.dataset.line = line;
    }
    row.addEventListener('click', () => line ? send('line', line) : send('open', path));
    return item;
  }));
}

function showDetails({ details, cards }) {
  const { activeElement } = document;
  const focused = page.details.contains(activeElement)
    ? [...page.details.querySelectorAll('button')].indexOf(activeElement) : -1;
  page.details.replaceChildren();
  if (!details) {
    add(page.details, 'p', 'note', texts.hint).hidden = !cards.length;
    return;
  }
  const head = add(page.details, 'div', 'group');
  add(head, 'h2', '', details.title);
  if (details.path) {
    add(head, 'button', 'button', texts.open)
      .addEventListener('click', () => send('open', details.path));
  }
  if (details.canCenter) {
    add(head, 'button', 'button', texts.center)
      .addEventListener('click', () => send('center', details.path));
  }
  if (details.rows.length) {
    addRows(add(page.details, 'ul', ''), details.rows);
  } else {
    add(page.details, 'p', 'note', texts.none);
  }
  if (focused >= 0) {
    [...page.details.querySelectorAll('button')][focused]?.focus();
  }
}

function mark({ current, details }) {
  page.graph.querySelectorAll('.card, .title').forEach((card) => {
    const isCurrent = card.dataset.path === current;
    card.classList.toggle('current', isCurrent);
    card.classList.toggle('selected', card.dataset.path === details?.path);
    (card.querySelector('.name') || card).toggleAttribute('aria-current', isCurrent);
  });
  scene?.groups.forEach(({ path, border }) =>
    border.classList.toggle('selected', path === details?.path));
  page.graph.querySelectorAll('.relation').forEach((line) => {
    line.classList.toggle('selected', line.dataset.key === details?.line);
    line.classList.toggle('near', !!details?.path &&
      JSON.parse(line.dataset.ends).includes(details.path));
  });
  page.rows.querySelectorAll('.row').forEach((row) =>
    row.toggleAttribute('aria-current', row.dataset.line === details?.line && !!details?.line));
}

/** Keeps one point in place, given by its distance from the center of the view. */
function setZoom(zoom, fromX = 0, fromY = 0) {
  // The free space around the graph makes the scroll position the point at the center of the view.
  const { view, graph } = page;
  const next = Math.min(2, Math.max(0.2, zoom));
  const x = (view.scrollLeft + fromX) / saved.zoom;
  const y = (view.scrollTop + fromY) / saved.zoom;
  saved.zoom = next;
  graph.style.zoom = next;
  page.zoom.textContent = Math.round(next * 100) + '%';
  view.scrollLeft = x * next - fromX;
  view.scrollTop = y * next - fromY;
  save();
}

/** Shows the whole graph if it fits, or else as much of it as possible around the middle. */
function showMiddle({ cards, middle }) {
  const place = scene?.boxes.get(middle || cards[0].path);
  const center = (at, size, room) => size <= room
    ? size / 2 : Math.min(size - room / 2, Math.max(room / 2, at));
  if (place) {
    const { view } = page;
    view.scrollLeft = center((place.x - frame.left) * saved.zoom, frame.width * saved.zoom,
      view.clientWidth);
    view.scrollTop = center((place.y - frame.top) * saved.zoom, frame.height * saved.zoom,
      view.clientHeight);
  }
}

window.addEventListener('message', (event) => {
  data = event.data;
  const { mode, center, position, hasPositions, layout, lines, broken, notice } = data;
  page.back.setAttribute('aria-disabled', !data.canGoBack);
  page.forward.setAttribute('aria-disabled', !data.canGoForward);
  page.mode.value = mode;
  page.middle.hidden = mode === 'project';
  page.middle.textContent = center || texts.choose;
  page.middle.title = texts.choose;
  page.positionGroup.hidden = !hasPositions;
  page.position.textContent = position || texts.anytime;
  page.noPosition.hidden = !position;
  page.allLabel.hidden = !position;
  page.wide.checked = data.isWide;
  page.wide.parentElement.hidden = mode === 'project';
  page.all.checked = data.showsAll;
  page.frames.checked = data.hasFrames;
  page.frames.parentElement.hidden = !data.canFrame;
  page.category.replaceChildren(page.category.options[0], ...data.categories.map(({ name, label }) =>
    new Option(label, name)));
  page.category.value = data.category;
  page.category.parentElement.hidden = !data.categories.length;
  page.arrangement.value = data.arrangement;
  page.arrangement.parentElement.hidden = mode !== 'project';
  page.summary.textContent = data.summary;
  page.message.textContent = data.message;
  page.message.hidden = !data.message;
  page.notice.textContent = notice;
  page.notice.hidden = !notice;
  page.view.hidden = !layout;
  // Cards stay in place, with the focus, while only the selection changes.
  const next = JSON.stringify([layout, data.cards, data.frames, lines, data.middle]);
  if (drawn !== next) {
    drawn = next;
    const { activeElement } = document;
    const fold = activeElement?.dataset?.fold;
    const focused = activeElement?.closest?.('#graph [data-path]')?.dataset.path;
    draw(data);
    if (fold !== undefined) {
      page.graph.querySelectorAll('.fold').forEach((button) =>
        button.dataset.fold === fold && button.focus({ preventScroll: true }));
    } else if (focused) {
      const item = [...page.graph.querySelectorAll('.card, .title')]
        .find(({ dataset }) => dataset.path === focused);
      (item?.querySelector('.name') || item)?.focus({ preventScroll: true });
    }
  }
  const rows = JSON.stringify([lines, broken]);
  if (listed !== rows) {
    listed = rows;
    addRows(page.rows, lines.map(({ key, text }) => ({ text, line: key })));
    addRows(page.brokenRows, broken);
    page.listTitle.textContent = texts.list + ' (' + lines.length + ')';
    page.brokenTitle.textContent = texts.broken + ' (' + broken.length + ')';
    page.list.hidden = !lines.length;
    page.broken.hidden = !broken.length;
  }
  showDetails(data);
  mark(data);
  page.pane.hidden = !data.cards.length && !broken.length;
  const middle = getView(data);
  if (layout && !isRestored) {
    isRestored = true;
    page.graph.style.zoom = saved.zoom;
    page.zoom.textContent = Math.round(saved.zoom * 100) + '%';
    page.view.scrollLeft = saved.left;
    page.view.scrollTop = saved.top;
  }
  if (layout && saved.middle !== middle) {
    saved.middle = middle;
    showMiddle(data);
    save();
  }
});

page.view.addEventListener('scroll', () => {
  // Hidden elements report the top.
  if (isRestored && page.view.clientHeight) {
    saved.left = page.view.scrollLeft;
    saved.top = page.view.scrollTop;
    save();
  }
});
page.view.addEventListener('wheel', (event) => {
  // With Shift or sideways, the wheel still scrolls.
  if (event.shiftKey || !event.deltaY) {
    return;
  }
  event.preventDefault();
  const { left, top } = page.view.getBoundingClientRect();
  const turn = Math.min(100, Math.max(-100, event.deltaY));
  setZoom(saved.zoom * 1.2 ** (-turn / 100), event.clientX - left - page.view.clientWidth / 2,
    event.clientY - top - page.view.clientHeight / 2);
}, { passive: false });

let drag;
page.view.addEventListener('pointerdown', (event) => {
  const { view } = page;
  const { left, top } = view.getBoundingClientRect();
  // Touch already scrolls, and the scroll bars belong to the view as well.
  if (event.button || event.pointerType === 'touch' ||
    event.clientX - left >= view.clientWidth || event.clientY - top >= view.clientHeight) {
    return;
  }
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
    left: view.scrollLeft, top: view.scrollTop, isMoving: false };
  const path = event.target.closest('.card, .title')?.dataset.path;
  if (path !== undefined) {
    const [place, point] = [scene.boxes.get(path), findPoint(event)];
    drag.card = { path, x: place.x - point.x, y: place.y - point.y };
  }
});
page.view.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId) {
    return;
  }
  if (!(event.buttons & 1)) {
    // The button was released outside before the drag began.
    drag = undefined;
    return;
  }
  const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
  if (!drag.isMoving && Math.hypot(x, y) > 4) {
    drag.isMoving = true;
    page.view.setPointerCapture(event.pointerId);
    page.view.classList.add('dragging');
  }
  if (drag.isMoving && drag.card) {
    const { path, x: fromX, y: fromY } = drag.card;
    // The card can disappear while it is dragged, when its file changes.
    if (scene?.boxes.has(path)) {
      const point = findPoint(event);
      findElement(path).classList.add('moving');
      moveCard(path, Math.round(point.x + fromX), Math.round(point.y + fromY));
    }
  } else if (drag.isMoving) {
    page.view.scrollLeft = drag.left - x;
    page.view.scrollTop = drag.top - y;
  }
});
const findElement = (path) =>
  scene.elements.get(path) || scene.groups.find((group) => group.path === path)?.title;
const endDrag = () => {
  page.view.classList.remove('dragging');
  if (drag?.isMoving && drag.card && scene) {
    findElement(drag.card.path)?.classList.remove('moving');
    settle();
  }
  // The click that ends a drag comes right after this.
  setTimeout(() => { drag = undefined; });
};
page.view.addEventListener('pointerup', endDrag);
page.view.addEventListener('pointercancel', endDrag);
page.view.addEventListener('click', (event) => {
  // A drag that starts on a card or line must not select it.
  if (drag?.isMoving) {
    event.stopPropagation();
  }
}, true);
page.back.addEventListener('click', () => send('back'));
page.forward.addEventListener('click', () => send('forward'));
page.mode.addEventListener('change', () => send('mode', page.mode.value));
page.middle.addEventListener('click', () => send('mode', 'entry'));
page.position.addEventListener('click', () => send('pickPosition'));
page.noPosition.addEventListener('click', () => send('clearPosition'));
page.wide.addEventListener('change', () => send('wide', page.wide.checked));
page.all.addEventListener('change', () => send('all', page.all.checked));
page.arrangement.addEventListener('change', () => send('arrangement', page.arrangement.value));
page.category.addEventListener('change', () => send('category', page.category.value));
page.frames.addEventListener('change', () => send('frames', page.frames.checked));
page.smaller.addEventListener('click', () => setZoom(saved.zoom / 1.25));
page.larger.addEventListener('click', () => setZoom(saved.zoom * 1.25));
page.fit.addEventListener('click', () => {
  if (data?.layout) {
    setZoom(Math.min(1, page.view.clientWidth / frame.width,
      page.view.clientHeight / frame.height));
    showMiddle(data);
  }
});
page.reset.addEventListener('click', () => {
  delete saved.moves[scene.view];
  draw(data);
  mark(data);
  showMiddle(data);
  save();
  // The button disappears.
  page.view.focus();
});
page.list.open = saved.isListOpen;
page.list.addEventListener('toggle', () => {
  saved.isListOpen = page.list.open;
  save();
});

send('ready');
`;

/** The page without its content, which follows as messages. */
export function renderGraphPage(nonce: string): string {
  const { l10n } = vscode;
  const policy = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; ` +
    `form-action 'none'; base-uri 'none'`;
  const texts = {
    open: l10n.t('Open file'), center: l10n.t('Put in the middle'), choose: l10n.t('Choose an entry…'),
    anytime: l10n.t('Any time'), list: l10n.t('All lines'), broken: l10n.t('Not drawn'),
    none: l10n.t('No relationships to show.'),
    fold: l10n.t('Fold the group'), unfold: l10n.t('Unfold the group'),
    hint: l10n.t('Select a character or a line to see the details.'),
  };
  const data = Object.entries(texts)
    .map(([key, text]) => `data-${key}="${escapeHtml(text)}"`).join(' ');
  const button = (id: string, text: string, title = '') =>
    `<button type="button" class="button" id="${id}"` +
    (title ? ` title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"` : '') +
    `>${escapeHtml(text)}</button>`;
  const step = (id: string, text: string, shape: string) =>
    `<button type="button" class="button step" id="${id}" aria-disabled="true" ` +
    `title="${escapeHtml(text)}" aria-label="${escapeHtml(text)}">` +
    `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${shape}"/></svg></button>`;
  const check = (id: string, text: string) =>
    `<label id="${id}Label"><input type="checkbox" id="${id}">${escapeHtml(text)}</label>`;
  const option = (value: string, text: string) =>
    `<option value="${value}">${escapeHtml(text)}</option>`;
  const fold = (id: string, rows: string) =>
    `<details id="${id}" hidden><summary id="${id}Title"></summary><ul id="${rows}"></ul></details>`;
  return `<!DOCTYPE html><html lang="${escapeHtml(vscode.env.language)}"><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<style nonce="${nonce}">${STYLE}</style></head><body ${data}><div id="bar">` +
    '<span class="group">' + step('back', l10n.t('Previous middle'), 'M13 8H3M7 4L3 8l4 4') +
    step('forward', l10n.t('Next middle'), 'M3 8h10M9 4l4 4-4 4') + '</span>' +
    `<label>${escapeHtml(l10n.t('Middle'))}<select id="mode">` +
    option('follow', l10n.t('The open file')) + option('entry', l10n.t('Chosen entry')) +
    option('project', l10n.t('Whole project')) + '</select></label>' + button('middle', '') +
    `<label>${escapeHtml(l10n.t('Category'))}<select id="category">` +
    `<option value="">${escapeHtml(l10n.t('All categories'))}</option></select></label>` +
    `<label>${escapeHtml(l10n.t('Arrangement'))}<select id="arrangement">` +
    option('rings', l10n.t('Rings')) + option('force', l10n.t('By closeness')) + '</select></label>' +
    `<span class="group" id="positionGroup">${escapeHtml(l10n.t('Story position'))}` +
    button('position', '') + button('noPosition', '✕', l10n.t('Clear the story position')) +
    '</span>' + check('wide', l10n.t('One more layer')) +
    check('all', l10n.t('Relations that do not hold')) + check('frames', l10n.t('Frames around groups')) +
    '<span class="group">' + button('smaller', '−', l10n.t('Zoom out')) + '<span id="zoom">100%</span>' +
    button('larger', '+', l10n.t('Zoom in')) + button('fit', l10n.t('Fit')) +
    button('reset', l10n.t('Reset positions')) + '</span>' +
    '<p id="message" role="status" hidden></p><p id="summary" role="status"></p></div>' +
    '<div id="view" tabindex="0" hidden><div id="space"><div id="graph"></div></div></div><p id="notice" hidden></p>' +
    '<div id="pane" hidden><div id="details"></div>' + fold('list', 'rows') +
    fold('broken', 'brokenRows') + '</div>' +
    `<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}
