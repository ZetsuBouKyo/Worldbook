import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import { findSection } from '../core/headings';
import { findIdAt, resolveId, suggestReferences } from '../core/reference-lookup';
import type { IdToken } from '../core/reference-lookup';
import { listUndeclaredReferences } from '../core/project-index';
import type { ProjectIndex } from '../core/project-index';
import { getEntryLabel } from './entry-label';
import type { LiveProjects } from './live-projects';

const MARKDOWN: vscode.DocumentSelector = { scheme: 'file', language: 'markdown' };

function toLocation(
  folder: vscode.WorkspaceFolder,
  path: string,
  { line, column }: SourcePosition,
  length: number,
): vscode.Location {
  const start = new vscode.Position(line - 1, column - 1);
  return new vscode.Location(
    vscode.Uri.joinPath(folder.uri, path), new vscode.Range(start, start.translate(0, length)));
}

/** Loads the index of the root that owns the document, never that of another root. */
export async function findProject(
  projects: LiveProjects,
  document: vscode.TextDocument,
): Promise<{ folder: vscode.WorkspaceFolder; index: ProjectIndex } | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const { version } = document;
  const index = folder && await projects.current(folder).catch(() => undefined);
  // Offsets taken from an older version would point to the wrong text.
  return folder && index && document.version === version ? { folder, index } : undefined;
}

export function registerReferenceProviders(
  context: vscode.ExtensionContext,
  projects: LiveProjects,
): void {
  const { languages } = vscode;

  async function findToken(document: vscode.TextDocument, position: vscode.Position): Promise<
    { folder: vscode.WorkspaceFolder; index: ProjectIndex; token: IdToken } | undefined
  > {
    const project = await findProject(projects, document);
    const token = project &&
      findIdAt(document.getText(), document.offsetAt(position), project.index);
    return project && token ? { ...project, token } : undefined;
  }

  context.subscriptions.push(
    languages.registerCompletionItemProvider(MARKDOWN, {
      async provideCompletionItems(document, position) {
        const project = await findProject(projects, document);
        const result = project &&
          suggestReferences(document.getText(), document.offsetAt(position), project.index);
        if (!result) {
          return undefined;
        }
        const start = document.positionAt(result.start);
        const range = new vscode.Range(start, document.positionAt(result.end));
        const typed = document.getText(new vscode.Range(start, position));
        const items = result.items.map(({ entry, heading, insertText }, order) => {
          const item = new vscode.CompletionItem(
            { label: heading ?? getEntryLabel(entry), description: entry.id },
            vscode.CompletionItemKind.Reference);
          item.detail = entry.path;
          item.insertText = insertText;
          item.range = range;
          // The core already matched names, aliases, IDs and headings, and sorted them.
          item.filterText = typed || insertText;
          item.sortText = String(order).padStart(6, '0');
          return item;
        });
        return new vscode.CompletionList(items, true);
      },
    }, '[', ' ', ',', '_', '#'),
    languages.registerDefinitionProvider(MARKDOWN, {
      async provideDefinition(document, position) {
        const found = await findToken(document, position);
        // Several entries open a list, so the author decides.
        return found && resolveId(found.index, found.token).map((entry) => {
          const { section } = found.token;
          const heading = section && findSection(entry.headings, section.text);
          return heading
            ? toLocation(found.folder, entry.path, heading, heading.text.length)
            : toLocation(found.folder, entry.path, entry.idPosition, entry.id.length);
        });
      },
    }),
    languages.registerReferenceProvider(MARKDOWN, {
      async provideReferences(document, position, { includeDeclaration }) {
        const found = await findToken(document, position);
        if (!found) {
          return undefined;
        }
        const { folder, index, token: { id } } = found;
        return index.entries.flatMap((entry) => [
          ...(includeDeclaration && entry.id === id ? [entry.idPosition] : []),
          ...entry.references.flatMap(({ values }) => values).filter((value) => value.id === id),
          ...(entry.knownBy ?? []).filter((value) => value.id === id),
          ...listUndeclaredReferences(index, entry).filter((value) => value.id === id),
          ...entry.links.filter((link) => link.id === id),
        ].map((item) => toLocation(folder, entry.path, item, id.length)));
      },
    }),
  );
}
