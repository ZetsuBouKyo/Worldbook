import { randomBytes } from 'node:crypto';
import { posix, relative } from 'node:path';
import * as vscode from 'vscode';
import { escapeHtml } from '../core/html';
import type { ProjectIndex } from '../core/project-index';
import { renderQueryResult } from '../core/query-html';
import { parseQuery } from '../core/query-parser';
import type { QueryProblem } from '../core/query-parser';
import { findUnreadFolder, runQuery } from '../core/query-run';
import type { UnreadFolder } from '../core/query-run';
import type { LiveProjects } from './live-projects';

/** The parts of markdown-it that are used here. VS Code brings its own copy. */
interface Token {
  info: string;
  content: string;
  map: [number, number] | null;
}

type RenderRule = (
  tokens: Token[], position: number, options: unknown, environment: unknown,
  renderer: { renderToken(tokens: Token[], position: number, options: unknown): string },
) => string;

interface MarkdownIt {
  renderer: { rules: Record<string, RenderRule | undefined> };
}

function describeProblem({ code, text }: QueryProblem): string {
  const { l10n } = vscode;
  switch (code) {
    case 'query-empty':
      return l10n.t('The query is empty. Start it with TABLE or LIST.');
    case 'query-incomplete':
      return l10n.t('The query ends too early.');
    case 'kind-unknown':
      return l10n.t('A query starts with TABLE or LIST, not with "{0}".', text);
    case 'unsupported':
      return text === '=>'
        ? l10n.t('"=>" only fits the condition of filter, such as ' +
          'filter(rows, (item) => item.type = "character").')
        : l10n.t('Worldbook does not support "{0}" in queries.', text);
    case 'function-unknown':
      return l10n.t('Worldbook has no function "{0}" for queries.', text);
    case 'argument-count':
      return l10n.t('The function "{0}" has too few or too many values.', text);
    case 'condition-expected':
      return l10n.t('The second value of "{0}" has to be a condition such as ' +
        '(item) => item.type = "character".', text);
    case 'text-unclosed':
      return l10n.t('This text has no closing quotation mark: {0}', text);
    case 'unexpected':
      return l10n.t('"{0}" does not fit here. Check the quotation marks, commas and ' +
        'parentheses before it, which have to be half-width.', text);
    case 'folder-expected':
      return l10n.t('FROM needs a folder in quotation marks, such as "notes/characters".');
    case 'from-misplaced':
      return l10n.t('FROM can only be used once, right after TABLE or LIST and its fields.');
    case 'date-invalid':
      return l10n.t('"{0}" is not a date.', text);
    case 'limit-invalid':
      return l10n.t('LIMIT needs a whole number, not "{0}".', text);
    case 'too-deep':
      return l10n.t('The query has too many nested parentheses.');
  }
}

function describeEmptyResult(folder: UnreadFolder | undefined): string {
  const { l10n } = vscode;
  const message = l10n.t('No entries match this query.');
  if (!folder) {
    return message;
  }
  return message + ' ' + (folder.excluded === undefined
    ? l10n.t('Queries do not read the folder "{0}". To list its Markdown files, add it to ' +
      '"query_directories" in .worldbook/config.yaml.', folder.path)
    : l10n.t('The folder "{0}" is not read, because "exclude" in .worldbook/config.yaml ' +
      'contains "{1}".', folder.path, folder.excluded));
}

/** A page with queries. `path` is relative to the project root. */
interface QueryPage {
  index: ProjectIndex;
  path: string;
  /** Lines of the file before the text that is rendered. */
  linesBefore: number;
}

// The start of a fence, also inside lists and quotes. Worldbook's own preview adds a mark to it.
const QUERY_FENCE = /^([ \t>*+-]*(?:\d+[.)][ \t]+)?(?:`{3,}|~{3,})[ \t]*dataview)(?=\s|$)/gm;

function explain(message: string, source: string): string {
  return `<p><strong>${escapeHtml(message)}</strong></p><pre><code>${escapeHtml(source)}</code></pre>`;
}

/** `line` is the line of the fence in the rendered text, counted from 0. */
function renderQuery(source: string, line: number, { index, path, linesBefore }: QueryPage): string {
  const { l10n } = vscode;
  const { query, problem } = parseQuery(source);
  if (problem) {
    // The query starts on the line after its fence.
    return explain(l10n.t('Line {0}: {1}',
      linesBefore + line + 1 + problem.line, describeProblem(problem)), source);
  }
  const directory = posix.dirname('/' + path);
  return renderQueryResult(runQuery(index, query), index, {
    entry: l10n.t('Entry'), empty: describeEmptyResult(findUnreadFolder(index.config, query)),
  }, (entry) => {
    const link = posix.relative(directory, '/' + entry.path)
      .split('/').map(encodeURIComponent).join('/');
    // A name like "a:b.md" would otherwise look like an address of its own.
    return link.startsWith('.') ? link : './' + link;
  });
}

/** Shows the results of queries in Markdown previews. It never changes a file. */
export class QueryPreview {
  /** A folder without a usable project has the value undefined. */
  private readonly indexes = new Map<string, ProjectIndex | undefined>();
  private isUsed = false;
  /** Pages that Worldbook's own preview is rendering, by the mark on their queries. */
  private readonly pages = new Map<string, QueryPage>();

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(projects.onDidUpdate(() => this.updateInBackground()));
  }

  /** Renders text for Worldbook's own preview, with the results of its queries. */
  async renderText(text: string, page: QueryPage): Promise<string> {
    const mark = 'wbquery' + randomBytes(16).toString('hex');
    this.pages.set(mark, page);
    try {
      const html = await vscode.commands.executeCommand<string>(
        'markdown.api.render', text.replace(QUERY_FENCE, '$1 ' + mark));
      // Code that only shows how to write a query is not one, and stays as written.
      return html.replaceAll(' ' + mark, '');
    } finally {
      this.pages.delete(mark);
    }
  }

  /** Called by the built-in Markdown extension, once for each of its renderers. */
  readonly extendMarkdownIt = <T extends MarkdownIt>(markdown: T): T => {
    const { rules } = markdown.renderer;
    const { fence } = rules;
    rules.fence = (tokens, position, options, environment, renderer) => {
      const token = tokens[position]!;
      const page = (environment as { currentDocument?: vscode.Uri } | undefined)?.currentDocument;
      // Text without a document may be on its way to somewhere else, so its queries stay as written.
      const [language, mark = ''] = token.info.trim().split(/\s+/);
      const own = this.pages.get(mark);
      if (language === 'dataview' && (page || own)) {
        const line = token.map?.[0];
        const place = line === undefined ? '' : ` class="code-line" data-line="${line}"`;
        const html = own ? renderQuery(token.content, line ?? 0, own)
          : this.render(token.content, page!, line ?? 0);
        return `<div${place}>${html}</div>\n`;
      }
      return fence
        ? fence(tokens, position, options, environment, renderer)
        : renderer.renderToken(tokens, position, options);
    };
    return markdown;
  };

  private render(source: string, page: vscode.Uri, line: number): string {
    const { l10n } = vscode;
    const folder = page.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(page) : undefined;
    if (!folder) {
      return explain(
        l10n.t('This page is not in a Worldbook project, so the query has no entries.'), source);
    }
    const key = folder.uri.toString();
    if (!this.indexes.has(key)) {
      this.isUsed = true;
      this.updateInBackground();
      return `<p><em>${escapeHtml(l10n.t('Reading the entries…'))}</em></p>`;
    }
    const index = this.indexes.get(key);
    if (!index) {
      return explain(l10n.t('This folder has no usable Worldbook project. ' +
        'Check .worldbook/config.yaml.'), source);
    }
    const path = relative(folder.uri.fsPath, page.fsPath).replaceAll('\\', '/');
    return renderQuery(source, line, { index, path, linesBefore: 0 });
  }

  private updateInBackground(): void {
    this.update().catch(() => undefined);
  }

  /** Asks open previews to render again, but only after an index has changed. */
  private async update(): Promise<void> {
    if (!this.isUsed) {
      return;
    }
    let isChanged = false;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const key = folder.uri.toString();
      const index = await this.projects.current(folder).catch(() => undefined);
      if (!this.indexes.has(key) || this.indexes.get(key) !== index) {
        this.indexes.set(key, index);
        isChanged = true;
      }
    }
    if (isChanged) {
      await vscode.commands.executeCommand('markdown.preview.refresh');
    }
  }
}
