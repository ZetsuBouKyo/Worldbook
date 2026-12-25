import { relative } from 'node:path';
import * as vscode from 'vscode';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import type { LiveProjects } from './live-projects';
import { findProject } from './reference-providers';

export interface ProjectEntry {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
  entry: IndexedEntry;
}

/** Finds the entry that a document holds, in the index of its own root. */
export async function findDocumentEntry(
  projects: LiveProjects,
  document: vscode.TextDocument | undefined,
): Promise<ProjectEntry | undefined> {
  if (document?.uri.scheme !== 'file') {
    return undefined;
  }
  const project = await findProject(projects, document);
  const path = project &&
    relative(project.folder.uri.fsPath, document.uri.fsPath).replaceAll('\\', '/');
  const entry = project?.index.entries.find((item) => item.path === path);
  return project && entry ? { ...project, entry } : undefined;
}
