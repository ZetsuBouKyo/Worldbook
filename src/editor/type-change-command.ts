import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import { changeType } from '../core/entry-type';
import { parseEntry } from '../core/entry-parser';
import type { EntryType } from '../core/project-config';
import { findBrokenPaths, findNewProblems } from '../narrative/type-change';
import type { ProjectEntry } from './active-entry';
import { getEntryLabel } from './entry-label';
import type { ImpactView } from './impact-view';
import { describeProblem } from './live-projects';
import type { LiveProjects } from './live-projects';
import { ensureDirectory, inspect } from './project-files';

interface TypeRequest {
  type: string;
  /** Undefined asks the author after showing what the change affects. */
  isMoved?: boolean;
}

interface ReviewItem extends vscode.QuickPickItem {
  isMoved?: boolean;
  place?: SourcePosition & { path: string };
}

export function isTypeRequest(value: unknown): value is TypeRequest {
  return !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';
}

async function askType({ entry, index }: ProjectEntry): Promise<EntryType | undefined> {
  const { l10n, window } = vscode;
  return (await window.showQuickPick(
    index.config.types.filter(({ key }) => key !== entry.type).map((type) => ({
      label: type.label, description: type.key, detail: type.directory, type,
    })),
    {
      title: l10n.t('New type of "{0}"', getEntryLabel(entry)), matchOnDescription: true,
      placeHolder: l10n.t('Nothing changes until you confirm.'), ignoreFocusOut: true,
    }))?.type;
}

/** Where the file belongs, or its present path when it already is in the folder of the type. */
function getNewPath({ entry, index }: ProjectEntry, type: EntryType): string {
  const isExcluded = index.config.warnings.some(({ code, name }) =>
    code === 'directory-excluded' && name === type.directory);
  return isExcluded || entry.path.toLowerCase().startsWith(type.directory.toLowerCase() + '/')
    ? entry.path
    : type.directory + '/' + basename(entry.path);
}

function listReview(project: ProjectEntry, type: EntryType, path: string, text: string): ReviewItem[] {
  const { l10n, QuickPickItemKind } = vscode;
  const { entry, index } = project;
  const problems = findNewProblems(index, entry, { path, text });
  const links = findBrokenPaths(index, entry, path);
  const getLabel = (file: string) => {
    const found = index.entries.find((item) => item.path === (file === path ? entry.path : file));
    return found ? getEntryLabel(found) : file;
  };
  const describePlace = (file: string, line: number) =>
    getLabel(file) + ' · ' + l10n.t('Line {0}', line);
  const group = (label: string, items: ReviewItem[]): ReviewItem[] => items.length
    ? [{ label: label + ' (' + items.length + ')', kind: QuickPickItemKind.Separator }, ...items]
    : [];
  const reviews = [
    ...group(l10n.t('New problems after the change'), problems.flatMap(({ path: file, diagnostics }) =>
      diagnostics.map((item): ReviewItem => ({
        label: '$(warning) ' + describeProblem(item), detail: describePlace(file, item.line),
        place: { path: file === path ? entry.path : file, line: item.line, column: item.column },
      })))),
    ...group(l10n.t('Links that stop working when the file moves'), links.map((link): ReviewItem => ({
      label: '$(link) ' + link.target, detail: describePlace(link.entry.path, link.line),
      place: { path: link.entry.path, line: link.line, column: link.column },
    }))),
  ];
  return [
    ...(path === entry.path ? [] : [{
      label: l10n.t('Change to "{0}" and move the file', type.label), detail: path, isMoved: true,
    }]),
    {
      label: l10n.t('Change to "{0}" and leave the file where it is', type.label),
      detail: entry.path, isMoved: false,
    },
    ...(reviews.length ? reviews : [{
      label: l10n.t('No other place needs a change.'), kind: QuickPickItemKind.Separator,
    }]),
  ];
}

/** Changes the type of the entry in the document. Links are only listed, never rewritten. */
export async function changeEntryType(
  projects: LiveProjects,
  view: ImpactView,
  document: vscode.TextDocument,
  project: ProjectEntry,
  request?: TypeRequest,
): Promise<boolean> {
  const { l10n, Uri, window, workspace } = vscode;
  const { entry, folder, index } = project;
  const type = request
    ? index.config.types.find(({ key }) => key === request.type)
    : await askType(project);
  if (!type || type.key === entry.type) {
    return false;
  }
  // Read the text each time, because it can change while a question is open.
  const read = () => {
    const text = document.getText();
    const change = parseEntry(text, index.config).entry?.id === entry.id
      ? changeType(text, type.key)
      : undefined;
    return change && {
      change, text: text.slice(0, change.start) + change.text + text.slice(change.end),
    };
  };
  const refuse = () => {
    void window.showWarningMessage(l10n.t(
      'Nothing was changed, because the field "type" is written in an unusual way. ' +
      'Edit it by hand.'));
    return false;
  };
  const planned = read();
  if (!planned) {
    return refuse();
  }
  const root = folder.uri.fsPath;
  const path = getNewPath(project, type);
  const isTaken = async () => {
    // Anything in the way counts, also a folder or a link with this name.
    const isFree = path === entry.path || await inspect(join(root, path), false)
      .then((exists) => !exists, () => false);
    if (!isFree) {
      void window.showWarningMessage(l10n.t(
        'Nothing was changed, because "{0}" already exists or cannot be used.', path));
    }
    return !isFree;
  };
  let isMoved = request?.isMoved;
  if (isMoved === undefined) {
    if (await isTaken()) {
      return false;
    }
    const choice = await window.showQuickPick(listReview(project, type, path, planned.text), {
      title: l10n.t('Change "{0}" to "{1}"', getEntryLabel(entry), type.label),
      placeHolder: l10n.t('Choose a place below to look at it first. Nothing changes then.'),
      matchOnDetail: true, ignoreFocusOut: true,
    });
    if (choice?.place) {
      const { line, column } = choice.place;
      const position = new vscode.Position(line - 1, column - 1);
      await window.showTextDocument(
        Uri.joinPath(folder.uri, choice.place.path), { selection: new vscode.Range(position, position) });
    }
    if (choice?.isMoved === undefined) {
      return false;
    }
    isMoved = choice.isMoved;
  }
  const newPath = isMoved ? path : entry.path;
  // Other files can change while the question is open, so the links come from the present index.
  const current = await projects.current(folder) ?? index;
  const links = findBrokenPaths(current, entry, newPath).map((link) =>
    link.entry.path === entry.path ? { ...link, entry: { ...link.entry, path: newPath } } : link);
  if (isMoved && await isTaken()) {
    return false;
  }
  const change = read()?.change;
  if (!change) {
    return refuse();
  }
  const uri = Uri.joinPath(folder.uri, newPath);
  const edit = new vscode.WorkspaceEdit();
  if (newPath !== entry.path) {
    try {
      await ensureDirectory(root, type.directory);
    } catch {
      void window.showWarningMessage(l10n.t(
        'Nothing was changed, because "{0}" already exists or cannot be used.', type.directory));
      return false;
    }
    // Move first. When that fails, the type stays as it was.
    edit.renameFile(document.uri, uri, { overwrite: false });
  }
  edit.replace(uri, new vscode.Range(
    document.positionAt(change.start), document.positionAt(change.end)), change.text);
  const isDone = await workspace.applyEdit(edit);
  projects.schedule(document.uri);
  projects.schedule(uri);
  if (!isDone) {
    void window.showWarningMessage(l10n.t(
      'The type could not be changed. Check where the file is and what its "type" says.'));
    return false;
  }
  await view.show({ ...project, entry: { ...entry, path: newPath } }, undefined, links);
  void window.showInformationMessage(l10n.t(
    'Changed to "{0}". The ID stays the same. The file is not saved yet.', type.label));
  return true;
}
