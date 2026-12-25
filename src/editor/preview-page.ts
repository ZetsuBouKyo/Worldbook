import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';

/** Sent to the page whenever something that it shows changes. */
export interface PreviewContent {
  /** Path of the entry. The page returns to the top when another entry is shown. */
  path: string;
  heading: string;
  /** Shown instead of both tabs, for example when no entry is open. */
  notice: string;
  text: string;
  images: string;
  /** Folders that relative images in the text and images starting with `/` are read from. */
  base: string;
  root: string;
}

const STYLE = `
/* Only the tabs scroll. A fixed body keeps links to headings from moving the tab bar. */
body { position: fixed; inset: 0; display: flex; flex-direction: column; margin: 0; padding: 0; }
[hidden] { display: none !important; }
button { font: inherit; }
[role=tablist] { display: flex; flex: none; padding: 0 12px;
  border-bottom: 1px solid var(--vscode-panel-border); }
[role=tab] { padding: 8px 10px; border: 0; border-bottom: 2px solid transparent; background: none;
  color: var(--vscode-descriptionForeground); cursor: pointer; }
[role=tab][aria-selected=true] { color: var(--vscode-foreground);
  border-bottom-color: var(--vscode-focusBorder); }
[role=tabpanel], #notice { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 12px 20px 32px; }
[role=tabpanel]:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
#heading, .file, .empty, #notice { color: var(--vscode-descriptionForeground); }
a { color: var(--vscode-textLink-foreground); }
a.entry { text-decoration: none; }
a.entry:hover { text-decoration: underline; }
.missing { border-bottom: 1px dashed var(--vscode-descriptionForeground); }
.blocked { padding: 2px 6px; border: 1px dashed var(--vscode-descriptionForeground);
  color: var(--vscode-descriptionForeground); }
#body { font-size: 14px; line-height: 1.7; overflow-wrap: break-word; }
#body h1, #body h2, #body h3, #body h4, #body h5, #body h6 { line-height: 1.3; margin: 1.4em 0 0.6em; }
#body h1, #body h2 { padding-bottom: 0.3em; border-bottom: 1px solid var(--vscode-panel-border); }
#body img { max-width: 100%; }
#body blockquote { margin: 0 0 1em; padding: 0 1em;
  border-left: 4px solid var(--vscode-textBlockQuote-border);
  background: var(--vscode-textBlockQuote-background); }
#body pre { padding: 12px; overflow: auto; background: var(--vscode-textCodeBlock-background); }
#body code { font-family: var(--vscode-editor-font-family); }
#body table { border-collapse: collapse; }
#body th, #body td { padding: 4px 10px; border: 1px solid var(--vscode-panel-border); }
/* The page does not run style attributes, but Markdown tables set the alignment with them. */
#body [style="text-align:right"] { text-align: right; }
#body [style="text-align:center"] { text-align: center; }
#images h2 { font-size: 1.1em; margin: 20px 0 8px; }
.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
figure { margin: 0; min-width: 0; }
.open { display: block; width: 100%; padding: 0; border: 0; cursor: pointer;
  background: var(--vscode-editorWidget-background); }
.grid img { display: block; width: 100%; height: 200px; object-fit: contain; }
figcaption { font-size: 0.9em; overflow-wrap: anywhere; padding: 4px 0; }
.action { padding: 0; margin-right: 12px; border: 0; background: none; cursor: pointer;
  color: var(--vscode-textLink-foreground); }
.owners { display: flex; flex-wrap: wrap; }
button:focus-visible, a:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const tabs = [...document.querySelectorAll('[role=tab]')];
const pages = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')));
const [heading, body, images, notice] = ['heading', 'body', 'images', 'notice']
  .map((id) => document.getElementById(id));
const { blocked, online } = document.body.dataset;
// VS Code discards the page while it is hidden, but keeps this state.
const view = vscode.getState() || { tab: 0, path: '', scroll: [0, 0] };
let shown = {};
let blocks = [];
let isRestored = false;

function show() {
  tabs.forEach((tab, position) => {
    const isSelected = position === view.tab;
    tab.setAttribute('aria-selected', isSelected);
    tab.tabIndex = isSelected ? 0 : -1;
    pages[position].hidden = !isSelected || !!shown.notice;
  });
  notice.hidden = !shown.notice;
  notice.textContent = shown.notice || '';
  pages[view.tab].scrollTop = view.scroll[view.tab];
}

function select(position) {
  view.tab = position;
  vscode.setState(view);
  show();
}

// Images have no height until they are loaded, so the first position is set again after them.
function restoreScroll() {
  const top = view.scroll[0];
  const started = performance.now();
  Promise.all([...body.querySelectorAll('img')].map((image) => image.decode().catch(() => {})))
    .then(() => {
      // Later, the author may already have scrolled.
      if (top && performance.now() - started < 1000) {
        view.scroll[0] = top;
        show();
      }
    });
}

function replaceImage(image, content) {
  const source = image.getAttribute('data-src') || image.getAttribute('src') || '';
  image.removeAttribute('srcset');
  if (/^https:/i.test(source) && online) {
    return;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:|[\\\\/]{2})/i.test(source)) {
    const note = document.createElement('span');
    note.className = 'blocked';
    note.title = source;
    note.textContent = [blocked, image.getAttribute('alt')].filter(Boolean).join(' · ');
    image.replaceWith(note);
    return;
  }
  image.src = source.startsWith('/') ? content.root + source.slice(1)
    : new URL(source, content.base).href;
}

// Replaces only the blocks that changed, so that images do not load again and the page stays still.
function fill(content) {
  // A parsed document does not load anything until its nodes are moved into the page.
  const parsed = new DOMParser().parseFromString(content.text, 'text/html');
  parsed.querySelectorAll('script, style, link, meta, base, iframe, frame, object, embed, source')
    .forEach((element) => element.remove());
  const next = [...parsed.body.childNodes].map((node) => node.outerHTML || node.textContent);
  parsed.querySelectorAll('img').forEach((image) => replaceImage(image, content));
  const nodes = [...parsed.body.childNodes];
  const shortest = Math.min(blocks.length, next.length);
  let start = 0;
  while (start < shortest && blocks[start] === next[start]) {
    start++;
  }
  let end = 0;
  while (end < shortest - start && blocks.at(-1 - end) === next.at(-1 - end)) {
    end++;
  }
  const old = [...body.childNodes];
  const following = old[old.length - end] || null;
  old.slice(start, old.length - end).forEach((node) => node.remove());
  nodes.slice(start, nodes.length - end).forEach((node) => body.insertBefore(node, following));
  blocks = next;
}

window.addEventListener('message', ({ data }) => {
  const before = shown;
  shown = data;
  // Keep the text of an entry that cannot be read for a moment while the author types.
  if (!data.notice) {
    if (view.path !== data.path) {
      view.path = data.path;
      view.scroll = [0, 0];
      vscode.setState(view);
    }
    if (body.dataset.path !== data.path) {
      body.dataset.path = data.path;
      body.replaceChildren();
      blocks = [];
    }
    heading.textContent = data.heading;
    fill(data);
    if (images.dataset.html !== data.images) {
      images.dataset.html = data.images;
      images.innerHTML = data.images;
    }
  }
  show();
  if (!isRestored && !data.notice) {
    isRestored = true;
    restoreScroll();
  }
});

pages.forEach((page, position) => page.addEventListener('scroll', () => {
  if (!page.hidden) {
    view.scroll[position] = page.scrollTop;
    vscode.setState(view);
  }
}));

tabs.forEach((tab, position) => {
  tab.addEventListener('click', () => select(position));
  tab.addEventListener('keydown', ({ key }) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[key];
    if (step) {
      select((position + step + tabs.length) % tabs.length);
      tabs[view.tab].focus();
    }
  });
});

// Runs before VS Code handles links, which only knows web addresses and headings of this page.
window.addEventListener('click', (event) => {
  const target = event.target instanceof Element && event.target.closest('a, button[data-action]');
  if (!target) {
    return;
  }
  const { action, path, entry, section, href } = target.dataset;
  if (action) {
    vscode.postMessage({ action, path });
    return;
  }
  const link = href || target.getAttribute('href') || '';
  if (entry === undefined && /^(?:#|https?:|mailto:)/i.test(link)) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (entry !== undefined) {
    vscode.postMessage({ action: 'entry', path: entry, section });
  } else if (link && !/^(?:[a-z][a-z0-9+.-]*:|[\\\\/]{2})/i.test(link)) {
    vscode.postMessage({ action: 'link', path: link });
  }
}, true);

vscode.postMessage({ action: 'ready' });
`;

/** The page without its content, which follows as messages. */
export function renderPreviewPage(source: string, nonce: string, loadOnline: boolean): string {
  const { l10n } = vscode;
  const policy = `default-src 'none'; img-src ${source}${loadOnline ? ' https:' : ''}; ` +
    `style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; ` +
    `form-action 'none'; base-uri 'none'`;
  const tab = (id: string, label: string) =>
    `<button role="tab" id="${id}-tab" aria-controls="${id}">${escapeHtml(label)}</button>`;
  return `<!DOCTYPE html><html lang="${escapeHtml(vscode.env.language)}"><head>` +
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<meta name="referrer" content="no-referrer"><style nonce="${nonce}">${STYLE}</style></head>` +
    `<body data-blocked="${escapeHtml(l10n.t('Online image not loaded'))}" ` +
    `data-online="${loadOnline ? 'yes' : ''}"><div role="tablist">` +
    tab('text', l10n.t('Preview')) + tab('images', l10n.t('Images')) + '</div>' +
    '<div role="tabpanel" id="text" aria-labelledby="text-tab" tabindex="0" hidden>' +
    '<div id="heading"></div><div id="body"></div></div>' +
    '<div role="tabpanel" id="images" aria-labelledby="images-tab" tabindex="0" hidden></div>' +
    `<p id="notice" hidden></p><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}
