import { randomBytes } from 'node:crypto';
import { posix, relative } from 'node:path';
import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import { findSection } from '../core/headings';
import { readFrontMatter } from '../core/entry';
import { escapeHtml } from '../core/html';
import { markLinks, placeLinks } from '../core/preview-links';
import type { ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { renderEntryLink } from './entry-link';
import { isGalleryAction, readGallery, renderGallery } from './gallery';
import type { Gallery, GalleryAction } from './gallery';
import type { LiveProjects } from './live-projects';
import { renderPreviewPage } from './preview-page';
import type { PreviewContent } from './preview-page';
import { renderProperties } from './properties';
import type { QueryPreview } from './query-preview';
import { findProject } from './reference-providers';

export interface Preview {
  title: string;
  /** Name and type of the entry, or the name of a file that is not an entry. */
  heading: string;
  /** Rendered text of the entry. */
  text: string;
  /** Line of the file for each heading of the text, counted from 1. */
  headings: number[];
  /** Rendered fields of the front matter. */
  properties: string;
  gallery: Gallery;
  /** Missing when there is no entry to show. */
  source?: { folder: vscode.WorkspaceFolder; path: string };
  /** Explains why there is no entry. */
  notice?: string;
}

const LOAD_ONLINE_IMAGES = 'worldbook.preview.loadOnlineImages';
const OUTLINE_SCROLLS_EDITOR = 'worldbook.preview.outlineScrollsEditor';

interface PageText {
  path: string;
  body: string;
  /** Line of the file on which `body` starts. */
  bodyLine: number;
}

async function renderText(
  { path, body, bodyLine }: PageText,
  index: ProjectIndex,
  queries: QueryPreview,
): Promise<{ text: string; headings: number[] }> {
  const { l10n } = vscode;
  const explain = (message: string) =>
    ({ text: `<p class="empty">${escapeHtml(message)}</p>`, headings: [] });
  if (!body.trim()) {
    return explain(index.entries.some((entry) => entry.path === path)
      ? l10n.t('This entry has no text yet.') : l10n.t('This page has no text yet.'));
  }
  const marked = markLinks(body);
  try {
    const html = await queries.renderText(marked.text, { index, path, linesBefore: bodyLine - 1 });
    // The page finds a heading by its position. Line numbers stay here, because in the page they
    // would make every block after a new line look changed.
    const headings: number[] = [];
    const plain = html.replace(/(<h[1-6]\b[^>]*?) data-line="(\d+)"/g,
      (_, tag: string, line: string) => {
        headings.push(bodyLine + Number(line));
        return tag + ' data-heading=""';
      }).replace(/ data-line="\d+"/g, '');
    return {
      headings,
      text: placeLinks(plain, marked, ({ id, section, text, written }) =>
        renderEntryLink(id, index, { label: text?.trim(), section: section?.text, written })),
    };
  } catch {
    return explain(l10n.t('Worldbook could not show the text. ' +
      'Check that the built-in Markdown extension is enabled.'));
  }
}

/** Shows the entry or page in the active editor, with fields and images. It never changes a file. */
export class EntryPreview {
  private panel?: vscode.WebviewPanel;
  private document = vscode.window.activeTextEditor?.document;
  private column = vscode.window.activeTextEditor?.viewColumn;
  private generation = 0;
  private nonce = '';
  private content?: PreviewContent;
  private shown?: Preview;

  constructor(
    context: vscode.ExtensionContext,
    private readonly projects: LiveProjects,
    private readonly queries: QueryPreview,
  ) {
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
    // Other pages of the project can hold queries and notes. They have no fields or images.
    const isPage = path && document.languageId === 'markdown' &&
      !project.index.problems.some((file) => file.path === path);
    if (project && !entry && isPage) {
      const { folder, index } = project;
      const name = posix.basename(path);
      const written = document.getText();
      const body = readFrontMatter(written)?.body ?? written;
      const bodyLine = written.slice(0, written.length - body.length).split('\n').length;
      const notice = l10n.t('This page is not an entry.');
      return {
        title: l10n.t('Preview: {0}', name), heading: name,
        ...await renderText({ path, body, bodyLine }, index, this.queries),
        properties: `<p class="empty">${escapeHtml(notice)}</p>`,
        gallery: { groups: [], notice }, source: { folder, path },
      };
    }
    if (!project || !entry) {
      return {
        title: l10n.t('Preview'), heading: '', text: '', headings: [], properties: '',
        gallery: { groups: [] },
        notice: project?.index.problems.some((file) => file.path === path)
          ? l10n.t('This entry cannot be read. See the Problems panel.')
          : l10n.t('Open an entry or another Markdown page of the project to preview it.'),
      };
    }
    const { folder, index } = project;
    const label = getEntryLabel(entry);
    const [{ text, headings }, gallery] = await Promise.all([
      renderText(entry, index, this.queries), readGallery(folder, entry, index),
    ]);
    return {
      title: l10n.t('Preview: {0}', label),
      heading: [label, getTypeLabel(entry, index)].filter(Boolean).join(' · '),
      text, headings, properties: renderProperties(entry, index), gallery,
      source: { folder, path: entry.path },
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

  /**
   * Moves the cursor of the author's editor to a heading, counted from 0. With the text in view,
   * this only happens when the author's settings ask for it.
   */
  async goToHeading(position: number, isTextHidden: boolean): Promise<void> {
    const { source, headings } = this.shown ?? {};
    const line = headings?.[position];
    if (!source || !line ||
        !isTextHidden && !vscode.workspace.getConfiguration().get(OUTLINE_SCROLLS_EDITOR)) {
      return;
    }
    const uri = vscode.Uri.joinPath(source.folder.uri, source.path);
    const { window } = vscode;
    // The focus stays in the outline, so that the author can go on to the next heading.
    const editor = window.visibleTextEditors.find(({ document }) =>
      document.uri.toString() === uri.toString()) ??
      await window.showTextDocument(uri, {
        viewColumn: this.column ?? vscode.ViewColumn.One, preserveFocus: true,
      });
    const start = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(start, start);
    editor.revealRange(new vscode.Range(start, start), vscode.TextEditorRevealType.AtTop);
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
    const { source, title, heading, text, properties, gallery, notice } = preview;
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
      heading, text, properties,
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
      { enableScripts: true, localResourceRoots: [], enableFindWidget: true },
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
    const { action, path, section, position, isTextHidden } =
      (message ?? {}) as Record<string, unknown>;
    if (action === 'ready') {
      // The page starts empty again whenever its tab was hidden.
      this.send();
    } else if (typeof path !== 'string') {
      return;
    } else if (action === 'entry') {
      await this.openEntry(path, typeof section === 'string' ? section : undefined);
    } else if (action === 'heading') {
      // The author may have opened another entry since the page was updated.
      if (path === this.content?.path && typeof position === 'number') {
        await this.goToHeading(position, isTextHidden === true);
      }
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
