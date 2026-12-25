import { randomBytes } from 'node:crypto';
import { posix, relative } from 'node:path';
import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import { findSection } from '../core/headings';
import { escapeHtml } from '../core/html';
import { markLinks, placeLinks } from '../core/preview-links';
import type { MarkedLink } from '../core/preview-links';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { isGalleryAction, readGallery, renderGallery } from './gallery';
import type { Gallery, GalleryAction } from './gallery';
import type { LiveProjects } from './live-projects';
import { renderPreviewPage } from './preview-page';
import type { PreviewContent } from './preview-page';
import { findProject } from './reference-providers';

export interface Preview {
  title: string;
  /** Name and type of the entry. */
  heading: string;
  /** Rendered text of the entry. */
  text: string;
  gallery: Gallery;
  /** Missing when there is no entry to show. */
  source?: { folder: vscode.WorkspaceFolder; path: string };
  /** Explains why there is no entry. */
  notice?: string;
}

const LOAD_ONLINE_IMAGES = 'worldbook.preview.loadOnlineImages';

function renderLink(link: MarkedLink, index: ProjectIndex): string {
  const { id, section, text } = link;
  const entries = index.entriesById.get(id) ?? [];
  const [entry] = entries;
  const label = text?.trim();
  if (!entry) {
    const title = vscode.l10n.t('No entry in this project has the ID "{0}".', id);
    return `<span class="missing" title="${escapeHtml(title)}">` +
      `${escapeHtml(label || link.written)}</span>`;
  }
  const title = [getEntryLabel(entry), section?.text, getTypeLabel(entry, index)]
    .filter(Boolean).join(' · ');
  return `<a class="entry" href="#" data-entry="${escapeHtml(id)}" ` +
    (section ? `data-section="${escapeHtml(section.text)}" ` : '') +
    `title="${escapeHtml(title)}">${escapeHtml(label || getEntryLabel(entry))}</a>`;
}

async function renderText(entry: IndexedEntry, index: ProjectIndex): Promise<string> {
  const { l10n } = vscode;
  if (!entry.body.trim()) {
    return `<p class="empty">${escapeHtml(l10n.t('This entry has no text yet.'))}</p>`;
  }
  const marked = markLinks(entry.body);
  try {
    const html = await vscode.commands.executeCommand<string>('markdown.api.render', marked.text);
    // Line numbers would make every block after a new line look changed.
    return placeLinks(html.replace(/ data-line="\d+"/g, ''), marked,
      (link) => renderLink(link, index));
  } catch {
    return `<p class="empty">${escapeHtml(l10n.t('Worldbook could not show the text. ' +
      'Check that the built-in Markdown extension is enabled.'))}</p>`;
  }
}

/** Shows the text and the images of the entry in the active editor. It never changes a file. */
export class EntryPreview {
  private panel?: vscode.WebviewPanel;
  private document = vscode.window.activeTextEditor?.document;
  private column = vscode.window.activeTextEditor?.viewColumn;
  private generation = 0;
  private nonce = '';
  private content?: PreviewContent;
  private shown?: Preview;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(
      { dispose: () => this.panel?.dispose() },
      vscode.commands.registerCommand('worldbook.previewEntry', () => this.open()),
      projects.onDidUpdate(() => this.refreshInBackground()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(LOAD_ONLINE_IMAGES)) {
          this.loadPage();
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last entry while the focus is in the preview or an image.
        if (editor?.document.uri.scheme === 'file') {
          this.document = editor.document;
          this.column = editor.viewColumn;
          this.refreshInBackground();
        }
      }),
    );
  }

  /** The page as it is loaded, before it receives its content. */
  get page(): string | undefined {
    return this.panel?.webview.html;
  }

  /** Reads what the preview shows for the current entry. */
  async read(): Promise<Preview> {
    const { l10n } = vscode;
    const { document } = this;
    const project = document && await findProject(this.projects, document);
    const path = project &&
      relative(project.folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
    const entry = project?.index.entries.find((item) => item.path === path);
    if (!project || !entry) {
      return {
        title: l10n.t('Preview'), heading: '', text: '', gallery: { groups: [] },
        notice: project?.index.problems.some((file) => file.path === path)
          ? l10n.t('This entry cannot be read. See the Problems panel.')
          : l10n.t('Open an entry to preview it.'),
      };
    }
    const { folder, index } = project;
    const label = getEntryLabel(entry);
    const [text, gallery] = await Promise.all([
      renderText(entry, index), readGallery(folder, entry, index),
    ]);
    return {
      title: l10n.t('Preview: {0}', label),
      heading: [label, getTypeLabel(entry, index)].filter(Boolean).join(' · '),
      text, gallery, source: { folder, path: entry.path },
    };
  }

  /** Runs a button of the images. Only paths that are currently shown are accepted. */
  async run(action: GalleryAction, path: string): Promise<void> {
    const { source, gallery } = this.shown ?? {};
    const isShown = gallery?.groups.some(({ images }) => images.some((image) =>
      image.path === path ||
      action === 'open' && image.owners.some((owner) => owner.path === path)));
    if (!source || !isShown) {
      return;
    }
    const uri = vscode.Uri.joinPath(source.folder.uri, path);
    if (action === 'copy') {
      await vscode.env.clipboard.writeText(path);
      vscode.window.setStatusBarMessage(vscode.l10n.t('Copied: {0}', path), 3000);
    } else if (action === 'reveal') {
      await vscode.commands.executeCommand('revealFileInOS', uri);
    } else {
      await this.openFile(uri);
    }
  }

  /** Opens an entry that the text links to. Unknown IDs do nothing, so no file is created. */
  async openEntry(id: string, section?: string): Promise<void> {
    const folder = this.shown?.source?.folder;
    const index = folder && await this.projects.current(folder);
    const entries = index?.entriesById.get(id) ?? [];
    const entry = entries.length < 2 ? entries[0] : (await vscode.window.showQuickPick(
      entries.map((item) => ({ label: getEntryLabel(item), detail: item.path, item })),
      { title: vscode.l10n.t('Several entries have the ID "{0}"', id) },
    ))?.item;
    if (folder && entry) {
      await this.openFile(vscode.Uri.joinPath(folder.uri, entry.path),
        section && findSection(entry.headings, section) || entry.idPosition);
    }
  }

  /** Opens a file of the project that a Markdown link names, relative to the entry. */
  async openLink(link: string): Promise<void> {
    const { source } = this.shown ?? {};
    const [, target, fragment] = /^([^?#]*)[^#]*#?(.*)$/s.exec(link) ?? [];
    let path: string;
    try {
      path = decodeURIComponent(target ?? '');
    } catch {
      return;
    }
    if (!source || !path) {
      return;
    }
    path = path.startsWith('/')
      ? posix.normalize(path).slice(1)
      : posix.join(posix.dirname(source.path), path);
    if (/^\.\.(?:\/|$)|[\\:]/.test(path)) {
      return;
    }
    const uri = vscode.Uri.joinPath(source.folder.uri, path);
    const isFile = await vscode.workspace.fs.stat(uri).then(
      ({ type }) => (type & vscode.FileType.File) !== 0, () => false);
    if (!isFile) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('This file does not exist: {0}', path));
      return;
    }
    const line = Number(/^L(\d+)/.exec(fragment ?? '')?.[1] ?? 0);
    await this.openFile(uri, line ? { line, column: 1 } : undefined);
  }

  /** Updates the panel. Resolves to undefined when it is closed or a newer update started. */
  async refresh(): Promise<Preview | undefined> {
    const generation = ++this.generation;
    if (!this.panel) {
      return undefined;
    }
    const preview = await this.read();
    const { panel } = this;
    if (!panel || generation !== this.generation) {
      return undefined;
    }
    const { webview } = panel;
    const { source, title, heading, text, gallery, notice } = preview;
    this.shown = preview;
    // Keep the folder while an entry cannot be read, so that the page is not loaded again.
    if (source && webview.options.localResourceRoots?.join() !== source.folder.uri.toString()) {
      webview.options = { enableScripts: true, localResourceRoots: [source.folder.uri] };
    }
    panel.title = title;
    const toFolder = (path: string) => source
      ? webview.asWebviewUri(vscode.Uri.joinPath(source.folder.uri, path)).toString()
        .replace(/\/*$/, '/')
      : '';
    const content: PreviewContent = {
      path: source ? source.folder.uri.toString() + '/' + source.path : '',
      heading, text,
      notice: notice ?? '',
      images: source ? renderGallery(gallery, source.folder, webview) : '',
      base: toFolder(posix.dirname(source?.path ?? '')),
      root: toFolder('.'),
    };
    if (JSON.stringify(content) !== JSON.stringify(this.content)) {
      this.content = content;
      this.send();
    }
    return preview;
  }

  private async open(): Promise<Preview | undefined> {
    if (this.panel) {
      this.panel.reveal(undefined, true);
      return this.refresh();
    }
    const panel = vscode.window.createWebviewPanel(
      'worldbook.preview', vscode.l10n.t('Preview'),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] },
    );
    this.panel = panel;
    this.content = undefined;
    this.nonce = randomBytes(16).toString('hex');
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      this.receive(message).catch(() => vscode.window.showErrorMessage(
        vscode.l10n.t('Worldbook could not open this file. Check its permissions.')));
    });
    this.loadPage();
    return this.refresh();
  }

  private loadPage(): void {
    if (this.panel) {
      const { webview } = this.panel;
      webview.html = renderPreviewPage(webview.cspSource, this.nonce,
        vscode.workspace.getConfiguration().get(LOAD_ONLINE_IMAGES) === true);
    }
  }

  private send(): void {
    if (this.content) {
      void this.panel?.webview.postMessage(this.content);
    }
  }

  private async receive(message: unknown): Promise<void> {
    const { action, path, section } = (message ?? {}) as Record<string, unknown>;
    if (action === 'ready') {
      // The page starts empty again whenever its tab was hidden.
      this.send();
    } else if (typeof path !== 'string') {
      return;
    } else if (action === 'entry') {
      await this.openEntry(path, typeof section === 'string' ? section : undefined);
    } else if (action === 'link') {
      await this.openLink(path);
    } else if (isGalleryAction(action)) {
      await this.run(action, path);
    }
  }

  /** Opens beside the preview, so that it stays visible. */
  private async openFile(uri: vscode.Uri, position?: SourcePosition): Promise<void> {
    const start = position && new vscode.Position(position.line - 1, position.column - 1);
    await vscode.commands.executeCommand('vscode.open', uri, {
      viewColumn: this.column ?? vscode.ViewColumn.One,
      ...(start ? { selection: new vscode.Range(start, start) } : {}),
    });
  }

  private refreshInBackground(): void {
    this.refresh().catch(() => {
      void vscode.window.showErrorMessage(vscode.l10n.t('Worldbook could not update the preview.'));
    });
  }
}
