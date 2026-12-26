import * as vscode from 'vscode';
import { readFrontMatter } from '../core/entry';
import { getEntryExcerpt } from '../core/entry-name';
import { parseEntry } from '../core/entry-parser';
import type { ParsedReference } from '../core/entry-parser';
import { listRecordIds } from '../core/knowledge-fields';
import { findFrontMatterIds } from '../core/front-matter-ids';
import { findIdAt, resolveId } from '../core/reference-lookup';
import type { IdToken } from '../core/reference-lookup';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { findWikilinks } from '../core/wikilinks';
import { getEntryLabel, getTypeLabel } from './entry-label';
import type { LiveProjects } from './live-projects';
import { findProject } from './reference-providers';

const MARKDOWN: vscode.DocumentSelector = { scheme: 'file', language: 'markdown' };

function describeEntry(
  folder: vscode.WorkspaceFolder,
  index: ProjectIndex,
  entry: IndexedEntry,
): vscode.MarkdownString {
  // Author text is added as plain text, so it cannot create links or run commands.
  const result = new vscode.MarkdownString();
  result.appendText(getEntryLabel(entry));
  const facts = [getTypeLabel(entry, index), entry.status].filter(Boolean).join(' · ');
  if (facts) {
    result.appendMarkdown('\n\n').appendText(facts);
  }
  const excerpt = getEntryExcerpt(entry.body);
  if (excerpt && entry.name !== entry.id) {
    result.appendMarkdown('\n\n').appendText(excerpt);
  }
  const uri = vscode.Uri.joinPath(folder.uri, entry.path).toString();
  return result.appendMarkdown(
    `\n\n[${vscode.l10n.t('Open source')}](${uri.replace(/[()]/g, encodeURIComponent)})`);
}

/** Shows current names next to IDs. The names are drawn by the editor and never saved. */
export function registerEntryHints(
  context: vscode.ExtensionContext,
  projects: LiveProjects,
): void {
  const { languages } = vscode;
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    changed,
    projects.onDidUpdate(() => changed.fire()),
    languages.registerHoverProvider(MARKDOWN, {
      async provideHover(document, position) {
        const project = await findProject(projects, document);
        const token = project &&
          findIdAt(document.getText(), document.offsetAt(position), project.index);
        const matches = project && token ? resolveId(project.index, token) : [];
        return project && token && matches.length
          ? new vscode.Hover(
              matches.map((entry) => describeEntry(project.folder, project.index, entry)),
              new vscode.Range(document.positionAt(token.start),
                document.positionAt(token.section?.end ?? token.end)))
          : undefined;
      },
    }),
    languages.registerInlayHintsProvider(MARKDOWN, {
      onDidChangeInlayHints: changed.event,
      async provideInlayHints(document, range) {
        const project = await findProject(projects, document);
        if (!project) {
          return undefined;
        }
        const { index } = project;
        const text = document.getText();
        const hints: vscode.InlayHint[] = [];
        const add = (
          position: vscode.Position, token: Pick<IdToken, 'id' | 'target' | 'also'>, shown?: string,
        ) => {
          const { id } = token;
          const matches = resolveId(index, token);
          // A duplicate ID has no single name to show; the Problems panel reports it.
          const [entry] = matches;
          if (entry && matches.length === 1 && range.contains(position)) {
            const label = getEntryLabel(entry);
            if (label !== shown && label !== id) {
              const hint = new vscode.InlayHint(position, label);
              hint.paddingLeft = true;
              hints.push(hint);
            }
          }
        };
        const { entry } = parseEntry(text, index.config);
        const fields: (Pick<ParsedReference, 'also' | 'values'> & { target?: string })[] = [
          ...(entry?.references ?? []),
          { target: undefined, values: entry?.knownBy ?? [] },
          ...(entry ? listRecordIds(entry, index.config) : [])
            .map((value) => ({ target: value.target || undefined, values: [value] })),
        ];
        const listed = new Set<string>();
        for (const { target, also, values } of fields) {
          for (const { id, line, column } of values) {
            listed.add(line + ':' + id);
            add(new vscode.Position(line - 1, column - 1 + id.length), { id, target, also });
          }
        }
        for (const { id, end } of findFrontMatterIds(text)) {
          const position = document.positionAt(end);
          // A declared field already added its hint, using the target type.
          if (!listed.has(position.line + 1 + ':' + id)) {
            add(position, { id });
          }
        }
        const body = readFrontMatter(text)?.body ?? text;
        for (const { id, end, text: shown } of findWikilinks(body)) {
          add(document.positionAt(text.length - body.length + end), { id }, shown);
        }
        return hints;
      },
    }),
  );
}
