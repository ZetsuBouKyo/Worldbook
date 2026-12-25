import { randomBytes } from 'node:crypto';
import { relative } from 'node:path';
import * as vscode from 'vscode';
import { describeFolders, findImageOwners, planImageSearch } from '../core/image-rules';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { findImages } from './image-files';
import type { ImageFile } from './image-files';
import type { LiveProjects } from './live-projects';
import { findProject } from './reference-providers';

export interface GalleryImage extends ImageFile {
  folders: string;
  /** Other entries that this image also belongs to. */
  owners: { path: string; label: string; type: string }[];
}

export interface GalleryGroup {
  label: string;
  images: GalleryImage[];
  /** Fields that must be filled before this group can be searched. */
  missing: string[];
}

export interface Gallery {
  title: string;
  folder?: vscode.WorkspaceFolder;
  groups: GalleryGroup[];
  /** Explains why there are no groups. */
  notice?: string;
}

export type GalleryAction = 'open' | 'copy' | 'reveal';

const ACTIONS: readonly string[] = ['open', 'copy', 'reveal'] satisfies GalleryAction[];

const STYLE = `
body { padding: 0 16px 16px; }
h2 { font-size: 1.1em; margin: 20px 0 8px; }
.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
figure { margin: 0; min-width: 0; }
.open { display: block; width: 100%; padding: 0; border: 0; cursor: pointer;
  background: var(--vscode-editorWidget-background); }
img { display: block; width: 100%; height: 200px; object-fit: contain; }
figcaption { font-size: 0.9em; overflow-wrap: anywhere; padding: 4px 0; }
.file, .empty { color: var(--vscode-descriptionForeground); }
.action { padding: 0; margin-right: 12px; border: 0; background: none; cursor: pointer;
  font: inherit; color: var(--vscode-textLink-foreground); }
.owners { display: flex; flex-wrap: wrap; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
document.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (button) {
    vscode.postMessage({ action: button.dataset.action, path: button.dataset.path });
  }
});
`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => '&#' + character.charCodeAt(0) + ';');
}

/** Shows the images that belong to the entry in the active editor. */
export class GalleryView {
  private panel?: vscode.WebviewPanel;
  private document = vscode.window.activeTextEditor?.document;
  private column = vscode.window.activeTextEditor?.viewColumn;
  private generation = 0;
  private html = '';
  private nonce = '';
  private shown: Gallery = { title: '', groups: [] };

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(
      { dispose: () => this.panel?.dispose() },
      vscode.commands.registerCommand('worldbook.showImages', () => this.open()),
      projects.onDidUpdate(() => this.refreshInBackground()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last entry while the focus is in the gallery or an image.
        if (editor?.document.uri.scheme === 'file') {
          this.document = editor.document;
          this.column = editor.viewColumn;
          this.refreshInBackground();
        }
      }),
    );
  }

  /** Reads what the gallery shows for the current entry. */
  async read(): Promise<Gallery> {
    const { l10n } = vscode;
    const { document } = this;
    const project = document && await findProject(this.projects, document);
    const path = project &&
      relative(project.folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
    const entry = project?.index.entries.find((item: IndexedEntry) => item.path === path);
    if (!project || !entry) {
      return {
        title: l10n.t('Images'), groups: [],
        notice: l10n.t('Open an entry to see its images.'),
      };
    }
    const { folder, index } = project;
    const title = l10n.t('Images: {0}', getEntryLabel(entry));
    const groups = await this.readGroups(folder, entry, index);
    return groups.length ? { title, folder, groups } : {
      title, folder, groups,
      notice: l10n.t('No image paths are set for "{0}". Add "images" to this type in ' +
        '.worldbook/config.yaml.', getTypeLabel(entry, index) ?? entry.id),
    };
  }

  /** Runs a button of the gallery. Only paths that it currently shows are accepted. */
  async run(action: GalleryAction, path: string): Promise<void> {
    const { folder, groups } = this.shown;
    const isShown = groups.some(({ images }) => images.some((image) => image.path === path ||
      action === 'open' && image.owners.some((owner) => owner.path === path)));
    if (!folder || !isShown) {
      return;
    }
    const uri = vscode.Uri.joinPath(folder.uri, path);
    if (action === 'copy') {
      await vscode.env.clipboard.writeText(path);
      vscode.window.setStatusBarMessage(vscode.l10n.t('Copied: {0}', path), 3000);
    } else if (action === 'reveal') {
      await vscode.commands.executeCommand('revealFileInOS', uri);
    } else {
      // Open beside the gallery, so that it stays visible.
      await vscode.commands.executeCommand('vscode.open', uri, {
        viewColumn: this.column ?? vscode.ViewColumn.One,
      });
    }
  }

  /** Updates the panel. Resolves to undefined when it is closed or a newer update started. */
  async refresh(): Promise<Gallery | undefined> {
    const generation = ++this.generation;
    if (!this.panel) {
      return undefined;
    }
    const gallery = await this.read();
    const { panel } = this;
    if (!panel || generation !== this.generation) {
      return undefined;
    }
    this.shown = gallery;
    const roots = gallery.folder ? [gallery.folder.uri] : [];
    if (panel.webview.options.localResourceRoots?.join() !== roots.join()) {
      panel.webview.options = { enableScripts: true, localResourceRoots: roots };
    }
    panel.title = gallery.title;
    const html = this.render(gallery, panel.webview);
    // Setting the same page again would lose the scroll position while the author types.
    if (this.html !== html) {
      this.html = html;
      panel.webview.html = html;
    }
    return gallery;
  }

  private async open(): Promise<Gallery | undefined> {
    if (this.panel) {
      this.panel.reveal(undefined, true);
      return this.refresh();
    }
    const panel = vscode.window.createWebviewPanel(
      'worldbook.gallery', vscode.l10n.t('Images'),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] },
    );
    this.panel = panel;
    this.html = '';
    this.nonce = randomBytes(16).toString('hex');
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: { action?: unknown; path?: unknown }) => {
      if (typeof message?.path === 'string' && ACTIONS.includes(message.action as string)) {
        this.run(message.action as GalleryAction, message.path).then(undefined, () =>
          vscode.window.showErrorMessage(
            vscode.l10n.t('Worldbook could not open this file. Check its permissions.')));
      }
    });
    return this.refresh();
  }

  private refreshInBackground(): void {
    this.refresh().catch(() => {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Worldbook could not read the image folders. Check their permissions.'));
    });
  }

  private readGroups(
    folder: vscode.WorkspaceFolder,
    entry: IndexedEntry,
    index: ProjectIndex,
  ): Promise<GalleryGroup[]> {
    return Promise.all(planImageSearch(entry, index).map(async ({ label, searches, missing }) => {
      const files = await findImages(folder.uri.fsPath, searches, index.config.exclude);
      const paths = files.map(({ path }) => path);
      const folders = describeFolders(paths);
      const owners = findImageOwners(paths, entry, index);
      return {
        label, missing,
        images: files.map((file, position) => ({
          ...file,
          folders: folders[position]!,
          owners: owners[position]!.map((owner) => ({
            path: owner.path,
            label: getEntryLabel(owner),
            type: getTypeLabel(owner, index) ?? '',
          })),
        })),
      };
    }));
  }

  private render({ title, folder, groups, notice }: Gallery, webview: vscode.Webview): string {
    const { l10n } = vscode;
    const action = (name: GalleryAction, path: string, label: string) =>
      `<button class="action" data-action="${name}" data-path="${escapeHtml(path)}">` +
      `${escapeHtml(label)}</button>`;
    const body = groups.map(({ label, images, missing }) => {
      const items = images.map(({ path, version, folders, owners }) => {
        const uri = webview.asWebviewUri(vscode.Uri.joinPath(folder!.uri, path))
          .with({ query: 'v=' + Math.trunc(version) });
        const name = path.slice(path.lastIndexOf('/') + 1);
        const links = owners.map((owner) =>
          `<button class="action" data-action="open" data-path="${escapeHtml(owner.path)}" ` +
          `title="${escapeHtml(owner.type + ' · ' + owner.path)}">` +
          `${escapeHtml(owner.label)}</button>`).join('');
        return '<figure>' +
          `<button class="open" data-action="open" data-path="${escapeHtml(path)}" ` +
          `title="${escapeHtml(path)}"><img loading="lazy" src="${escapeHtml(uri.toString())}" ` +
          `alt="${escapeHtml(name)}"></button><figcaption>` +
          (links ? `<div class="owners">${links}</div>` : '') +
          (folders ? `<div>${escapeHtml(folders)}</div>` : '') +
          `<div class="file">${escapeHtml(name)}</div>` +
          action('copy', path, l10n.t('Copy path')) +
          action('reveal', path, l10n.t('Show in folder')) +
          '</figcaption></figure>';
      }).join('');
      const empty = missing.length
        ? l10n.t('Fill in "{0}" to find these images.', missing.join('", "'))
        : l10n.t('No images yet.');
      return `<h2>${escapeHtml(label)} (${images.length})</h2>` +
        (images.length ? `<div class="grid">${items}</div>`
          : `<p class="empty">${escapeHtml(empty)}</p>`);
    }).join('');
    const policy = `default-src 'none'; img-src ${webview.cspSource}; ` +
      `style-src 'nonce-${this.nonce}'; script-src 'nonce-${this.nonce}'`;
    return `<!DOCTYPE html><html lang="${escapeHtml(vscode.env.language)}"><head>` +
      `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">` +
      `<title>${escapeHtml(title)}</title><style nonce="${this.nonce}">${STYLE}</style></head>` +
      `<body>${notice ? `<p class="empty">${escapeHtml(notice)}</p>` : ''}${body}` +
      `<script nonce="${this.nonce}">${SCRIPT}</script></body></html>`;
  }
}
