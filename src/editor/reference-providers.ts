import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import { listRecordIds } from '../core/knowledge-fields';
import { suggestFields } from '../core/field-suggestions';
import { findSection } from '../core/headings';
import { findIdAt, resolveId, suggestReferences } from '../core/reference-lookup';
import type { IdToken } from '../core/reference-lookup';
import { suggestValues } from '../core/fixed-values';
import { suggestKinds } from '../core/relation-kinds';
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

function suggestFieldNames(
  document: vscode.TextDocument,
  position: vscode.Position,
  index: ProjectIndex,
): vscode.CompletionList | undefined {
  const result = suggestFields(document.getText(), document.offsetAt(position), index);
  if (!result) {
    return undefined;
  }
  const start = document.positionAt(result.start);
  const range = new vscode.Range(start, document.positionAt(result.end));
  const typed = document.getText(new vscode.Range(start, position));
  return new vscode.CompletionList(result.items.map((suggestion, order) => {
    const { field, target, also = [], shape, isList } = suggestion;
    const label = [target, ...also].flatMap((type) =>
      index.config.types.find(({ key }) => key === type)?.label ?? []).join(vscode.l10n.t(', '));
    const item = new vscode.CompletionItem(
      label ? { label: field, description: label } : field, vscode.CompletionItemKind.Property);
    item.insertText = new vscode.SnippetString().appendText(field + ': ');
    if (shape === 'many' || isList) {
      item.insertText.appendText('[').appendTabstop(0).appendText(']');
    }
    if (shape) {
      item.command = { command: 'editor.action.triggerSuggest', title: '' };
    }
    item.range = range;
    item.filterText = typed || field;
    item.sortText = String(order).padStart(6, '0');
    return item;
  }), true);
}

function suggestKindNames(
  document: vscode.TextDocument,
  position: vscode.Position,
  index: ProjectIndex,
): vscode.CompletionList | undefined {
  const result = suggestKinds(document.getText(), document.offsetAt(position), index);
  if (!result) {
    return undefined;
  }
  const { l10n } = vscode;
  const start = document.positionAt(result.start);
  const range = new vscode.Range(start, document.positionAt(result.end));
  const typed = document.getText(new vscode.Range(start, position));
  return new vscode.CompletionList(result.items.map(({ kind, insertText }, order) => {
    const roles = kind.from || kind.to ? (kind.from ?? '—') + ' → ' + (kind.to ?? '—') : undefined;
    const item = new vscode.CompletionItem(
      {
        label: kind.label,
        description: [roles, kind.isMutual && l10n.t('Both ways')].filter(Boolean).join(' · '),
      }, vscode.CompletionItemKind.EnumMember);
    item.insertText = insertText;
    item.range = range;
    item.filterText = typed || insertText;
    item.sortText = String(order).padStart(6, '0');
    if (kind.isMutual && result.mutualAt !== undefined) {
      item.additionalTextEdits = [
        vscode.TextEdit.insert(document.positionAt(result.mutualAt), 'mutual: true\n')];
    }
    return item;
  }), true);
}

/** Explains the words that a field accepts. */
function describeValue(value: string, builtIn: string | undefined): string {
  const { l10n } = vscode;
  const fields: Record<string, Record<string, string>> = {
    status: {
      idea: l10n.t('Idea'), draft: l10n.t('Draft'), spec: l10n.t('Settled'),
      deprecated: l10n.t('Deprecated'),
    },
    name_status: {
      unnamed: l10n.t('Unnamed'), temporary: l10n.t('Temporary name'),
      confirmed: l10n.t('Final name'),
    },
    visibility: {
      author: l10n.t('Only for the author'), player: l10n.t('May be shown to players'),
    },
    external_use: {
      allowed: l10n.t('May be handed over'), confirm: l10n.t('Ask before handing over'),
      forbidden: l10n.t('Must not leave the project'),
    },
  };
  const words: Record<string, string> = builtIn !== undefined ? fields[builtIn] ?? {} : {
    from: l10n.t('Members of the group in "from"'), to: l10n.t('Members of the group in "to"'),
    both: l10n.t('Members of both groups'), true: l10n.t('The first event of the loop for readers'),
  };
  return words[value] ?? '';
}

function suggestFixedValues(
  document: vscode.TextDocument, position: vscode.Position, index: ProjectIndex,
): vscode.CompletionList | undefined {
  const text = document.getText();
  const offset = document.offsetAt(position);
  const result = suggestValues(text, offset, index);
  const range = result &&
    new vscode.Range(document.positionAt(result.start), document.positionAt(result.end));
  const typed = result && text.slice(result.start, offset);
  return result && new vscode.CompletionList(result.items.map((value, order) => {
    const item = new vscode.CompletionItem(
      { label: value, description: result.isOwn ? '' : describeValue(value, result.builtIn) }, vscode.CompletionItemKind.EnumMember);
    item.range = range;
    // The core already chose what fits, which can be more than what starts with the same letters.
    item.filterText = typed || value;
    item.sortText = String(order).padStart(6, '0');
    return item;
  }), true);
}

/** The characters that VS Code itself reacts to. */
const TRIGGERS = ['[', ' ', ',', '_', '#'];

/** Whether the author wants suggestions without asking for them. */
function isAutomatic(document: vscode.TextDocument): boolean {
  return document.languageId === 'markdown' && document.uri.scheme === 'file' &&
    vscode.workspace.getConfiguration('editor', document).get('suggestOnTriggerCharacters') === true;
}

/** Shows the suggestions as if VS Code had started them, so an empty list stays silent. */
async function showSuggestions(): Promise<void> {
  await vscode.commands.executeCommand('editor.action.triggerSuggest', { auto: true });
}

/** Long enough to tell a click from the start of a selection or of a double click. */
const CLICK_DELAY_MS = 200;

/** Shows all choices when the author clicks the value of a field that lists them. */
async function suggestOnClick(
  projects: LiveProjects,
  { textEditor, selections, kind }: vscode.TextEditorSelectionChangeEvent,
): Promise<void> {
  const { document } = textEditor;
  const [selection] = selections;
  if (kind !== vscode.TextEditorSelectionChangeKind.Mouse || selections.length !== 1 ||
      !selection!.isEmpty || !isAutomatic(document)) {
    return;
  }
  const { version } = document;
  await new Promise((done) => setTimeout(done, CLICK_DELAY_MS));
  const isUnchanged = () => vscode.window.activeTextEditor === textEditor &&
    document.version === version && textEditor.selections.length === 1 &&
    textEditor.selection.isEqual(selection!);
  const project = isUnchanged() ? await findProject(projects, document) : undefined;
  const values = project &&
    suggestValues(document.getText(), document.offsetAt(selection!.active), project.index);
  // Fields for groups and loops are not chosen by clicking.
  if (values && (values.isOwn || values.builtIn !== undefined) && isUnchanged()) {
    await showSuggestions();
  }
}

/**
 * Shows the suggestions while the author types. VS Code does not do this for Markdown, and the
 * setting for it would also change every text that has nothing to do with entries.
 */
async function suggestWhileTyping(
  projects: LiveProjects,
  { document, contentChanges, reason }: vscode.TextDocumentChangeEvent,
): Promise<void> {
  const { window } = vscode;
  const [change] = contentChanges;
  if (!change || contentChanges.length > 1 || reason !== undefined ||
      window.activeTextEditor?.document !== document ||
      !change.text || /[\r\n]/.test(change.text) || TRIGGERS.includes(change.text) ||
      !isAutomatic(document)) {
    return;
  }
  const project = await findProject(projects, document);
  if (!project) {
    return;
  }
  const text = document.getText();
  const offset = change.rangeOffset + change.text.length;
  const references = suggestReferences(text, offset, project.index);
  const typed = references && text.slice(references.start, references.end);
  const kinds = references ? undefined : suggestKinds(text, offset, project.index);
  const kind = kinds && text.slice(kinds.start, kinds.end);
  const values = references || kinds ? undefined : suggestValues(text, offset, project.index);
  // An ID or a kind that was just accepted needs no more suggestions.
  const isOpen = references
    ? references.items.length > 0 && !project.index.entriesById.has(typed!)
    : kinds
    ? kinds.items.some(({ insertText }) => insertText !== kind)
    : values
    ? !values.items.includes(text.slice(values.start, values.end))
    : (suggestFields(text, offset, project.index)?.items.length ?? 0) > 0;
  const { version } = document;
  const isAtChange = () => {
    const editor = window.activeTextEditor;
    return editor?.document === document && document.version === version &&
      editor.selection.isEmpty && document.offsetAt(editor.selection.active) === offset;
  };
  // The cursor is reported after the text, for example when typing replaces a selection.
  for (let attempt = 0; isOpen && attempt < 5 && !isAtChange(); attempt++) {
    await new Promise((done) => setTimeout(done, 20));
  }
  if (isOpen && isAtChange()) {
    await showSuggestions();
  }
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
        if (!project) {
          return undefined;
        }
        const text = document.getText();
        const offset = document.offsetAt(position);
        const result = suggestReferences(text, offset, project.index);
        if (!result) {
          return suggestKindNames(document, position, project.index) ??
            suggestFixedValues(document, position, project.index) ??
            suggestFieldNames(document, position, project.index);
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
    }, ...TRIGGERS),
    vscode.workspace.onDidChangeTextDocument((event) => {
      void suggestWhileTyping(projects, event).catch(() => undefined);
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      void suggestOnClick(projects, event).catch(() => undefined);
    }),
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
          ...[...(entry.knownBy ?? []), ...listRecordIds(entry, index.config)]
            .filter((value) => value.id === id),
          ...listUndeclaredReferences(index, entry).filter((value) => value.id === id),
          ...entry.links.filter((link) => link.id === id),
        ].map((item) => toLocation(folder, entry.path, item, id.length)));
      },
    }),
  );
}
