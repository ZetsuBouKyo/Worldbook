import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import type { TimelineLayout } from './timeline-layout';

export interface TimelineCard {
  path: string;
  label: string;
  /** Names of the participants. */
  detail: string;
}

export interface TimelineSection {
  title: string;
  hint: string;
  cards: TimelineCard[];
  /** Missing when nothing decides the order of the cards. */
  layout?: TimelineLayout;
}

export interface TimelineOption {
  id: string;
  label: string;
}

/** Sent to the page whenever something that it shows changes. All text is already translated. */
export interface TimelineContent {
  /** Shown instead of the events. */
  notice: string;
  /** How many events are shown, and what the author should know about them. */
  summary: string;
  characters: TimelineOption[];
  storylines: TimelineOption[];
  /** IDs of the chosen filters, or empty. */
  character: string;
  storyline: string;
  sections: TimelineSection[];
  /** Path of the open event, or empty. */
  current: string;
  /** Paths of the shown events that nothing compares with the open one. */
  undecided: string[];
  /** Paths of events that only may happen after the open one, or never together with it. */
  possible: string[];
  excluded: string[];
}

const STYLE = `
body { position: fixed; inset: 0; display: flex; flex-direction: column; margin: 0; padding: 0; }
[hidden] { display: none !important; }
#bar { flex: none; display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 8px 16px;
  border-bottom: 1px solid var(--vscode-panel-border); }
label { display: flex; align-items: center; gap: 6px; min-width: 0; }
select { font: inherit; min-width: 0; max-width: 200px; padding: 2px 4px;
  color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background);
  border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border)); }
#summary { flex-basis: 100%; margin: 0; }
#summary, .hint, .detail, .mark { color: var(--vscode-descriptionForeground); }
#sections, #notice { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 4px 16px 32px; }
#notice { padding-top: 16px; color: var(--vscode-descriptionForeground); }
h2 { font-size: 1.1em; margin: 16px 0 2px; }
.hint { margin: 0 0 10px; }
.graph { position: relative; }
.graph.looped { margin: 18px 0; }
.graph svg { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.graph path { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1.5; }
.graph path.branch { stroke-dasharray: 6 4; }
.graph path.loop { stroke-dasharray: 2 4; stroke-linecap: round; }
.graph path.near { stroke: var(--vscode-focusBorder); stroke-width: 2.5; }
.graph .card { position: absolute; }
.list { display: flex; flex-wrap: wrap; gap: 10px; }
.card { box-sizing: border-box; width: 176px; height: 76px; padding: 6px 8px; overflow: hidden;
  display: flex; flex-direction: column; justify-content: center; gap: 2px;
  font: inherit; font-size: 13px; line-height: 17px; text-align: left; cursor: pointer;
  color: var(--vscode-foreground); background: var(--vscode-editorWidget-background);
  border: 1px solid var(--vscode-contrastBorder, var(--vscode-descriptionForeground));
  border-radius: 4px; }
.card:hover { background: var(--vscode-list-hoverBackground); }
.card:focus-visible, select:focus-visible, #sections:focus-visible {
  outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
#sections:focus-visible { outline-offset: -2px; }
.card.current { border: 2px solid var(--vscode-focusBorder); padding: 5px 7px;
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground); }
.card.current .detail, .card.current .mark { color: inherit; }
.card.undecided, .card.possible { border-style: dashed; }
.card.excluded { border-style: dotted; }
.card.excluded .label { text-decoration: line-through; }
.label { flex: none; max-height: 34px; overflow: hidden; display: -webkit-box;
  -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.detail, .mark { flex: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-size: 12px; line-height: 15px; }
.marked .label { white-space: nowrap; display: block; text-overflow: ellipsis; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const [character, storyline, summary, sections, notice] =
  ['character', 'storyline', 'summary', 'sections', 'notice']
    .map((id) => document.getElementById(id));
const { all, open, unsure, maybe, other } = document.body.dataset;
const CARD = { width: 176, height: 76, across: 192, down: 116 };
// VS Code discards the page while it is hidden, but keeps this state.
const view = vscode.getState() || { left: 0, top: 0, current: '' };
let drawn = '';
let isRestored = false;

function add(parent, tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) {
    element.textContent = text;
  }
  parent.append(element);
  return element;
}

function fillFilter(select, options, chosen) {
  const key = JSON.stringify(options);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...[{ id: '', label: all }, ...options]
      .map(({ id, label }) => new Option(label, id)));
  }
  select.value = chosen;
}

function addCard(parent, { path, label, detail }) {
  const card = add(parent, 'button', 'card');
  card.dataset.path = path;
  card.title = [label, detail].filter(Boolean).join('\\n');
  add(card, 'span', 'label', label);
  if (detail) {
    add(card, 'span', 'detail', detail);
  }
  add(card, 'span', 'mark').hidden = true;
  card.addEventListener('click', () => vscode.postMessage({ action: 'open', path }));
  return card;
}

const middle = (x) => x * CARD.across;

function addPath(svg, { from, to }, path, className) {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', path);
  line.setAttribute('class', className);
  line.dataset.from = from;
  line.dataset.to = to;
  svg.append(line);
}

/** Leaves the last card at its side, goes up beside all cards, and enters the first one. */
function drawLoop(svg, loop) {
  const side = Math.round(middle(loop.x));
  const [bottom, top] = [loop.start, loop.end].map(({ row }) => row * CARD.down);
  const [low, high] = [bottom + CARD.height + 14, top - 14];
  const start = middle(loop.start.x) + 24;
  const end = middle(loop.end.x) + 24;
  addPath(svg, loop, 'M' + start + ' ' + (bottom + CARD.height) + 'V' + low + 'H' + side +
    'V' + high + 'H' + end + 'V' + (top - 1) + 'M' + (end - 5) + ' ' + (top - 7) +
    'L' + end + ' ' + (top - 1) + 'L' + (end + 5) + ' ' + (top - 7), 'loop');
}

function drawLine(svg, { from, to, points, isBranch }) {
  const start = points[0];
  let path = 'M' + middle(start.x) + ' ' + (start.row * CARD.down + CARD.height);
  points.slice(1).forEach((point, position) => {
    const before = points[position];
    const top = point.row * CARD.down;
    const above = before.row * CARD.down + CARD.height;
    const half = (top + above) / 2;
    path += 'C' + middle(before.x) + ' ' + half + ' ' + middle(point.x) + ' ' + half + ' ' +
      middle(point.x) + ' ' + top;
    if (position < points.length - 2) {
      path += 'V' + (top + CARD.height);
    }
  });
  const end = points.at(-1);
  const top = end.row * CARD.down;
  path += 'M' + (middle(end.x) - 5) + ' ' + (top - 7) + 'L' + middle(end.x) + ' ' + (top - 1) +
    'L' + (middle(end.x) + 5) + ' ' + (top - 7);
  addPath(svg, { from, to }, path, isBranch ? 'branch' : '');
}

function drawSection({ title, hint, cards, layout }) {
  const section = add(sections, 'section', '');
  add(section, 'h2', '', title);
  add(section, 'p', 'hint', hint);
  if (!layout) {
    const list = add(section, 'div', 'list');
    cards.forEach((card) => addCard(list, card));
    return;
  }
  const graph = add(section, 'div', 'graph');
  const width = Math.ceil(middle(layout.width));
  const height = (layout.rows - 1) * CARD.down + CARD.height;
  graph.style.width = width + 'px';
  graph.style.height = height + 'px';
  graph.classList.toggle('looped', layout.loops.length > 0);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('aria-hidden', 'true');
  graph.append(svg);
  layout.lines.forEach((line) => drawLine(svg, line));
  layout.loops.forEach((loop) => drawLoop(svg, loop));
  const places = new Map(layout.cards.map((place) => [place.path, place]));
  cards.forEach((card) => {
    const { x, row } = places.get(card.path);
    const { style } = addCard(graph, card);
    style.left = middle(x) - CARD.width / 2 + 'px';
    style.top = row * CARD.down + 'px';
  });
}

function mark({ current, undecided, possible, excluded }) {
  const notes = new Map([
    ...undecided.map((path) => [path, ['undecided', unsure]]),
    ...possible.map((path) => [path, ['possible', maybe]]),
    ...excluded.map((path) => [path, ['excluded', other]]),
  ]);
  sections.querySelectorAll('.card').forEach((card) => {
    const { path } = card.dataset;
    const isCurrent = path === current;
    const [state, words] = isCurrent ? ['current', open] : notes.get(path) || ['', ''];
    ['current', 'undecided', 'possible', 'excluded'].forEach((name) =>
      card.classList.toggle(name, name === state));
    card.classList.toggle('marked', !!state);
    if (isCurrent) {
      card.setAttribute('aria-current', 'true');
    } else {
      card.removeAttribute('aria-current');
    }
    const note = card.querySelector('.mark');
    note.hidden = !state;
    note.textContent = words;
  });
  sections.querySelectorAll('.graph path').forEach((line) => line.classList.toggle('near',
    !!current && (line.dataset.from === current || line.dataset.to === current)));
}

// scrollIntoView would also move the frame around this page.
function showCurrent() {
  const card = sections.querySelector('.card.current');
  if (!card) {
    return;
  }
  const inner = card.getBoundingClientRect();
  const outer = sections.getBoundingClientRect();
  const move = (start, end, low, high) => start < low ? start - low - 24
    : end > high ? end - high + 24 : 0;
  sections.scrollTop += move(inner.top, inner.bottom, outer.top, outer.bottom);
  sections.scrollLeft += move(inner.left, inner.right, outer.left, outer.right);
}

window.addEventListener('message', ({ data }) => {
  fillFilter(character, data.characters, data.character);
  fillFilter(storyline, data.storylines, data.storyline);
  summary.textContent = data.summary;
  notice.textContent = data.notice;
  notice.hidden = !data.notice;
  sections.hidden = !!data.notice;
  // Cards stay in place, with the focus, while only the open event changes.
  const next = JSON.stringify(data.sections);
  if (drawn !== next) {
    drawn = next;
    const focused = document.activeElement?.dataset?.path;
    const { scrollLeft, scrollTop } = sections;
    sections.replaceChildren();
    data.sections.forEach(drawSection);
    sections.scrollLeft = scrollLeft;
    sections.scrollTop = scrollTop;
    if (focused) {
      [...sections.querySelectorAll('.card')].find(({ dataset }) => dataset.path === focused)
        ?.focus({ preventScroll: true });
    }
  }
  mark(data);
  if (!isRestored) {
    isRestored = true;
    sections.scrollLeft = view.left;
    sections.scrollTop = view.top;
  }
  if (view.current !== data.current) {
    view.current = data.current;
    vscode.setState(view);
    showCurrent();
  }
});

sections.addEventListener('scroll', () => {
  // Hidden elements report the top.
  if (isRestored && sections.clientHeight) {
    view.left = sections.scrollLeft;
    view.top = sections.scrollTop;
    vscode.setState(view);
  }
});

[character, storyline].forEach((select) => select.addEventListener('change', () =>
  vscode.postMessage(
    { action: 'filter', character: character.value, storyline: storyline.value })));

vscode.postMessage({ action: 'ready' });
`;

/** The page without its content, which follows as messages. */
export function renderTimelinePage(nonce: string): string {
  const { l10n } = vscode;
  const policy = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; ` +
    `form-action 'none'; base-uri 'none'`;
  const filter = (id: string, label: string) =>
    `<label>${escapeHtml(label)}<select id="${id}"></select></label>`;
  return `<!DOCTYPE html><html lang="${escapeHtml(vscode.env.language)}"><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<style nonce="${nonce}">${STYLE}</style></head>` +
    `<body data-all="${escapeHtml(l10n.t('All'))}" ` +
    `data-open="${escapeHtml(l10n.t('Open event'))}" ` +
    `data-maybe="${escapeHtml(l10n.t('May happen'))}" ` +
    `data-other="${escapeHtml(l10n.t('Does not happen'))}" ` +
    `data-unsure="${escapeHtml(l10n.t('Order not decided'))}"><div id="bar">` +
    filter('character', l10n.t('Character')) + filter('storyline', l10n.t('Storyline')) +
    '<p id="summary" role="status"></p></div>' +
    '<div id="sections" tabindex="0"></div><p id="notice" hidden></p>' +
    `<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}
