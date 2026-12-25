import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import { describeFolders, findImageOwners, planImageSearch } from '../core/image-rules';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { findImages } from './image-files';
import type { ImageFile } from './image-files';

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
  groups: GalleryGroup[];
  /** Explains why there are no groups. */
  notice?: string;
}

export type GalleryAction = 'open' | 'copy' | 'reveal';

const ACTIONS: readonly unknown[] = ['open', 'copy', 'reveal'] satisfies GalleryAction[];

export function isGalleryAction(action: unknown): action is GalleryAction {
  return ACTIONS.includes(action);
}

function readGroups(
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

/** Finds the images that belong to an entry. */
export async function readGallery(
  folder: vscode.WorkspaceFolder,
  entry: IndexedEntry,
  index: ProjectIndex,
): Promise<Gallery> {
  const { l10n } = vscode;
  try {
    const groups = await readGroups(folder, entry, index);
    return groups.length ? { groups } : {
      groups,
      notice: l10n.t('No image paths are set for "{0}". Add "images" to this type in ' +
        '.worldbook/config.yaml.', getTypeLabel(entry, index) ?? entry.id),
    };
  } catch {
    // The text of the entry stays readable without its images.
    return {
      groups: [],
      notice: l10n.t('Worldbook could not read the image folders. Check their permissions.'),
    };
  }
}

export function renderGallery(
  { groups, notice }: Gallery,
  folder: vscode.WorkspaceFolder,
  webview: vscode.Webview,
): string {
  const { l10n } = vscode;
  const action = (name: GalleryAction, path: string, label: string) =>
    `<button class="action" data-action="${name}" data-path="${escapeHtml(path)}">` +
    `${escapeHtml(label)}</button>`;
  if (notice) {
    return `<p class="empty">${escapeHtml(notice)}</p>`;
  }
  return groups.map(({ label, images, missing }) => {
    const items = images.map(({ path, version, folders, owners }) => {
      const uri = webview.asWebviewUri(vscode.Uri.joinPath(folder.uri, path))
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
}
