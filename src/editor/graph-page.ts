import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import { CARD, GAP, LABEL_HEIGHT, LABEL_PARTS, MARGIN } from './graph-layout';
import type { GraphLayout } from './graph-layout';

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
  /** Only an entry that is no character shows its type. */
  cards: { path: string; label: string; type?: string }[];
  lines: {
    key: string; text: string; ends: string[]; style: 'solid' | 'dashed' | 'faint';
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
.spoke { stroke: var(--vscode-descriptionForeground); stroke-width: 1; opacity: 0.35; }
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
.hub .label { -webkit-line-clamp: 1; }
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

/** Where the way from one card to another leaves the first one, with a little room. */
function leaveCard(from, to) {
  const [x, y] = [to.x - from.x, to.y - from.y];
  const part = Math.min(x ? ${CARD.width / 2 + GAP} / Math.abs(x) : Infinity,
    y ? ${CARD.height / 2 + GAP} / Math.abs(y) : Infinity, 0.5);
  return { x: Math.round(from.x + x * part), y: Math.round(from.y + y * part) };
}

const setAll = (shape, attributes) =>
  Object.entries(attributes).forEach(([name, value]) => shape.setAttribute(name, value));

function draw({ layout, cards, lines, middle }) {
  page.graph.replaceChildren();
  scene = undefined;
  if (!layout) {
    return;
  }
  const svg = addShape(page.graph, 'svg', '', { 'aria-hidden': 'true' });
  const spokes = layout.spokes.map(({ path }) =>
    ({ path, shape: addShape(svg, 'line', 'spoke', {}) }));
  const byKey = new Map(lines.map((line) => [line.key, line]));
  const relations = layout.lines.map(({ key, label, labels }) => {
    const { style, text, ends, toFirst, toSecond } = byKey.get(key);
    const group = addShape(svg, 'g', 'relation ' + style, {});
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
  const anchor = { ...places.get(middle || cards[0].path) };
  const moved = new Set();
  Object.entries(saved.moves[middle] || {}).forEach(([path, { x, y }]) => {
    if (places.has(path)) {
      places.set(path, { x: anchor.x + x, y: anchor.y + y });
      moved.add(path);
    }
  });
  const elements = new Map(cards.map(({ path, label, type }) => {
    const card = add(page.graph, 'button', 'card');
    card.classList.toggle('hub', type !== undefined);
    card.classList.toggle('middle', path === middle);
    card.dataset.path = path;
    card.title = label;
    add(card, 'span', 'label', label);
    if (type) {
      add(card, 'span', 'type', type);
    }
    card.addEventListener('click', () => send('card', path));
    return [path, card];
  }));
  scene = { svg, spokes, relations, places, anchor, moved, elements, middle };
  setFrame();
  arrange();
}

/** Makes room for every card, wherever it was moved. */
function setFrame() {
  const all = [...scene.places.values()];
  const { layout } = data;
  const [halfX, halfY] = [${CARD.width / 2 + MARGIN}, ${CARD.height / 2 + MARGIN}];
  const left = Math.min(0, ...all.map(({ x }) => x - halfX));
  const top = Math.min(0, ...all.map(({ y }) => y - halfY));
  const width = Math.max(layout.width, ...all.map(({ x }) => x + halfX)) - left;
  const height = Math.max(layout.height, ...all.map(({ y }) => y + halfY)) - top;
  frame = { left, top, width, height };
  page.graph.style.width = width + 'px';
  page.graph.style.height = height + 'px';
  setAll(scene.svg, { width, height, viewBox: [left, top, width, height].join(' ') });
  scene.elements.forEach((card, path) => placeCard(path));
  page.reset.hidden = !scene.moved.size;
}

function placeCard(path) {
  const { x, y } = scene.places.get(path);
  const { style } = scene.elements.get(path);
  style.left = x - ${CARD.width / 2} - frame.left + 'px';
  style.top = y - ${CARD.height / 2} - frame.top + 'px';
}

/** Draws all lines between the cards, or only those of one card. */
function arrange(only) {
  const { spokes, relations, places, moved, middle } = scene;
  const connect = (a, b) => {
    const [first, second] = [places.get(a), places.get(b)];
    return [leaveCard(first, second), leaveCard(second, first)];
  };
  spokes.forEach(({ path, shape }) => {
    const [from, to] = connect(middle, path);
    setAll(shape, { x1: from.x, y1: from.y, x2: to.x, y2: to.y });
  });
  const isMoved = ({ ends }) => ends.some((path) => moved.has(path));
  const changed = relations.filter(({ ends }) => !only || ends.includes(only))
    // Labels that can stay where they were have the first choice.
    .sort((a, b) => isMoved(a) - isMoved(b));
  changed.forEach((relation) => { relation.box = undefined; });
  const taken = [...places.values()].map(({ x, y }) =>
    ({ x, y, width: ${CARD.width}, height: ${CARD.height} }));
  taken.push(...relations.flatMap(({ box }) => box ? [box] : []));
  const isFree = (box) => !taken.some((other) =>
    Math.abs(box.x - other.x) * 2 < box.width + other.width &&
    Math.abs(box.y - other.y) * 2 < box.height + other.height);
  changed.forEach((relation) => {
    const { hit, line, tip, last, back, words, ends, toFirst, toSecond, label, labels } = relation;
    const [from, to] = connect(...ends);
    const way = 'M' + from.x + ' ' + from.y + 'L' + to.x + ' ' + to.y;
    hit.setAttribute('d', way);
    line.setAttribute('d', way);
    tip.setAttribute('d', (toFirst ? drawTip(from, to) : '') + (toSecond ? drawTip(to, from) : ''));
    const choices = labels.flatMap((item) => ${JSON.stringify(LABEL_PARTS)}.map((part) => ({
      ...item, x: Math.round(from.x + (to.x - from.x) * part),
      y: Math.round(from.y + (to.y - from.y) * part),
    })));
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

/** Moves one card. Its place is kept for this middle until the panel is closed. */
function moveCard(path, x, y) {
  const { places, moved, anchor, middle } = scene;
  places.set(path, { x, y });
  moved.add(path);
  (saved.moves[middle] ||= {})[path] = { x: x - anchor.x, y: y - anchor.y };
  placeCard(path);
  arrange(path);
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
  page.graph.querySelectorAll('.card').forEach((card) => {
    const isCurrent = card.dataset.path === current;
    card.classList.toggle('current', isCurrent);
    card.classList.toggle('selected', card.dataset.path === details?.path);
    card.toggleAttribute('aria-current', isCurrent);
  });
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
  const place = scene?.places.get(middle || cards[0].path);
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
  page.summary.textContent = data.summary;
  page.message.textContent = data.message;
  page.message.hidden = !data.message;
  page.notice.textContent = notice;
  page.notice.hidden = !notice;
  page.view.hidden = !layout;
  // Cards stay in place, with the focus, while only the selection changes.
  const next = JSON.stringify([layout, data.cards, lines, data.middle]);
  if (drawn !== next) {
    drawn = next;
    const focused = document.activeElement?.dataset?.path;
    draw(data);
    if (focused) {
      [...page.graph.querySelectorAll('.card')].find(({ dataset }) => dataset.path === focused)
        ?.focus({ preventScroll: true });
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
  const middle = mode === 'project' ? '' : data.middle;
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
  const path = event.target.closest('.card')?.dataset.path;
  if (path !== undefined) {
    const [place, point] = [scene.places.get(path), findPoint(event)];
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
    if (scene?.places.has(path)) {
      const point = findPoint(event);
      scene.elements.get(path).classList.add('moving');
      moveCard(path, Math.round(point.x + fromX), Math.round(point.y + fromY));
    }
  } else if (drag.isMoving) {
    page.view.scrollLeft = drag.left - x;
    page.view.scrollTop = drag.top - y;
  }
});
const endDrag = () => {
  page.view.classList.remove('dragging');
  if (drag?.isMoving && drag.card && scene) {
    scene.elements.get(drag.card.path)?.classList.remove('moving');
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
  delete saved.moves[scene.middle];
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
    `<span class="group" id="positionGroup">${escapeHtml(l10n.t('Story position'))}` +
    button('position', '') + button('noPosition', '✕', l10n.t('Clear the story position')) +
    '</span>' + check('wide', l10n.t('One more layer')) +
    check('all', l10n.t('Ended and not started')) +
    '<span class="group">' + button('smaller', '−', l10n.t('Zoom out')) + '<span id="zoom">100%</span>' +
    button('larger', '+', l10n.t('Zoom in')) + button('fit', l10n.t('Fit')) +
    button('reset', l10n.t('Reset positions')) + '</span>' +
    '<p id="message" role="status" hidden></p><p id="summary" role="status"></p></div>' +
    '<div id="view" tabindex="0" hidden><div id="space"><div id="graph"></div></div></div><p id="notice" hidden></p>' +
    '<div id="pane" hidden><div id="details"></div>' + fold('list', 'rows') +
    fold('broken', 'brokenRows') + '</div>' +
    `<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}
