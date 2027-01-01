import { join, relative } from 'node:path';
import * as vscode from 'vscode';
import type { ConfigWarning } from '../core/config-check';
import { ConfigError } from '../core/project-config';
import type { ProjectDiagnostic, ProjectIndex } from '../core/project-index';
import { checkStory } from '../narrative/story-check';
import { describeConfigError, describeConfigWarning, toRange } from './config-messages';
import { ProjectIndexes } from './project-indexes';

const UPDATE_DELAY_MS = 200;

const WARNINGS: readonly ProjectDiagnostic['code'][] = [
  'front-matter-missing', 'field-invalid', 'value-unlisted', 'value-not-single',
  'type-unknown',
  'reference-missing', 'reference-type-mismatch', 'link-missing',
  'requirement-unpresented', 'requirement-uncertain',
  'number-out-of-range', 'number-undeclared', 'initial-number-repeated', 'attitude-repeated',
  'shared-number-repeated', 'field-repeated', 'members-without-relation', 'members-without-group',
  'membership-without-group', 'loop-start-unused', 'branches-too-few', 'branches-in-line',
];

const NOTES: readonly ProjectDiagnostic['code'][] = [
  'field-id-unresolved', 'link-unresolved', 'section-missing', 'id-not-linkable',
  'scene-heading-missing', 'scene-heading-repeated', 'scene-order-differs', 'clue-scene-missing',
  'storyline-unresolved', 'storyline-unplanted', 'storyline-early',
];

export function describeProblem(diagnostic: ProjectDiagnostic): string {
  const { l10n } = vscode;
  const { code, field = '', id = '', section = '', target = '', also = [], yamlCode = '', names = [], value = '' } =
    diagnostic;
  switch (code) {
    case 'front-matter-missing':
      return l10n.t('This file has no YAML front matter, so it is not indexed.');
    case 'front-matter-unclosed':
      return l10n.t('The YAML front matter has no closing "---" line.');
    case 'yaml-syntax':
      return l10n.t('Invalid YAML ({0}). This file is not indexed until it is fixed.', yamlCode);
    case 'yaml-alias':
      return l10n.t('This YAML alias cannot be resolved.');
    case 'front-matter-not-mapping':
      return l10n.t('The YAML front matter must contain field names and values.');
    case 'field-missing':
      return l10n.t('The field "{0}" is required.', field);
    case 'field-invalid':
      return l10n.t('The value of "{0}" is not valid.', field);
    case 'value-unlisted':
      return l10n.t('{0} is not one of the values that .worldbook/config.yaml lists for "{1}".',
        value, field);
    case 'value-not-single':
      return l10n.t('"{0}" holds one value, not a list. To allow several, add "many: true" to ' +
        'the field in .worldbook/config.yaml.', field);
    case 'number-out-of-range':
      return l10n.t('The value of "{0}" is outside the range set in .worldbook/config.yaml.', field);
    case 'number-undeclared':
      return l10n.t('"{0}" is not declared in .worldbook/config.yaml, so it has no effect.', field);
    case 'initial-number-repeated':
      return l10n.t('Only one value of "{0}" can have no "since".', field);
    case 'attitude-repeated':
      return l10n.t('This character is already listed. Write all values for one character together.');
    case 'members-without-relation':
      return l10n.t('"{0}" only works in entries that relate two others.', field);
    case 'members-without-group':
      return l10n.t('"{0}" names an end that is not a group, so there are no members.', field);
    case 'membership-without-group':
      return l10n.t('This kind records who belongs to a group, but "to" is not a group.');
    case 'loop-start-unused':
      return l10n.t('No loop leads through this event, so "loop_start" has no effect.');
    case 'branches-too-few':
      return l10n.t('"{0}" needs at least two entries, of which only one happens.', field);
    case 'branches-in-line':
      return l10n.t('"{0}" and "{1}" cannot exclude each other, because one comes after the other.',
        names[0] ?? id, names[1] ?? '');
    case 'shared-number-repeated':
      return l10n.t('"{0}" between "{1}" and "{2}" is recorded in more than one relationship.',
        field, names[0] ?? '', names[1] ?? '');
    case 'type-unknown':
      return l10n.t('This entry type is not declared in .worldbook/config.yaml.');
    case 'parse-failed':
      return l10n.t('Worldbook could not parse this entry.');
    case 'file-unreadable':
      return l10n.t('Worldbook could not open this file. Check its permissions.');
    case 'duplicate-id':
      return l10n.t('The ID "{0}" is used by more than one entry.', id);
    case 'field-repeated':
      return l10n.t('The value "{0}" of "{1}" is also used by: {2}', value, field, names.join(', '));
    case 'reference-missing':
    case 'field-id-unresolved':
    case 'link-missing':
      return l10n.t('No entry in this project has the ID "{0}".', id);
    case 'reference-type-mismatch':
      if (also.length) {
        return l10n.t('"{0}" is not an entry of one of the types that "{2}" accepts: {1}',
          id, [target, ...also].join(l10n.t(', ')), field);
      }
      return l10n.t('"{0}" is not an entry of type "{1}", which "{2}" requires.',
        id, target, field);
    case 'link-unresolved':
      return l10n.t('No entry has the ID "{0}". Links need an entry ID, not a name. ' +
        'If the entry is not written yet, you can leave this for later.', id);
    case 'section-missing':
      return l10n.t('The entry "{0}" has no heading "{1}". The link opens the start of the entry.',
        id, section);
    case 'id-not-linkable':
      return l10n.t('Links in the text cannot use the ID "{0}", because "#", "|", "[" and "]" ' +
        'are part of the link syntax. Reference fields still work.', id);
    case 'scene-heading-missing':
      return l10n.t('The text has no heading "{0}" for this scene.', section);
    case 'scene-heading-repeated':
      return l10n.t('The heading "{0}" is used more than once, so the scene is not clear.', section);
    case 'scene-order-differs':
      return l10n.t('The scene "{0}" comes earlier in the text than in the list. ' +
        'The order of the list counts.', section);
    case 'story-order-cycle':
      return l10n.t('These entries would have to happen after themselves: {0}', names.join(' → ')) +
        (value ? ' ' + l10n.t('If the story loops on purpose, add "loop_start: true" to "{0}", ' +
          'which readers meet first.', value) : '');
    case 'group-cycle':
      return l10n.t('This group would belong to itself: {0}', names.join(' → '));
    case 'validity-reversed':
      return l10n.t('This ends at "{0}", which happens before it begins at "{1}".',
        names[0] ?? id, names[1] ?? '');
    case 'unlock-cycle':
      return l10n.t('Readers can never start these chapters, because each one waits for the ' +
        'next: {0}', names.join(' → '));
    case 'requirement-unpresented':
      return l10n.t('Readers must know "{0}", but no scene shows it.', names[0] ?? id);
    case 'requirement-uncertain':
      return l10n.t('Readers must know "{0}", but may not have seen a scene that shows it.',
        names[0] ?? id);
    case 'clue-scene-missing':
      return l10n.t('The entry "{0}" has no scene with the heading "{1}".', id, section);
    case 'storyline-unresolved':
      return l10n.t('The storyline "{0}" has clues, but nothing resolves it yet.', names[0] ?? id);
    case 'storyline-unplanted':
      return l10n.t('The storyline "{0}" is resolved, but has no clues.', names[0] ?? id);
    case 'storyline-early':
      return l10n.t('Readers may see how the storyline "{0}" ends before any clue.',
        names[0] ?? id);
  }
}

function getSeverity(code: ProjectDiagnostic['code']): vscode.DiagnosticSeverity {
  if (NOTES.includes(code)) {
    return vscode.DiagnosticSeverity.Information;
  }
  return WARNINGS.includes(code)
    ? vscode.DiagnosticSeverity.Warning
    : vscode.DiagnosticSeverity.Error;
}

function toWarning(warning: ConfigWarning): vscode.Diagnostic {
  const result = new vscode.Diagnostic(
    toRange(warning), describeConfigWarning(warning), vscode.DiagnosticSeverity.Warning);
  result.source = 'Worldbook';
  result.code = warning.code;
  return result;
}

function toDiagnostic(root: string, problem: ProjectDiagnostic): vscode.Diagnostic {
  const start = new vscode.Position(problem.line - 1, problem.column - 1);
  const result = new vscode.Diagnostic(
    new vscode.Range(start, start.translate(0, (problem.section ?? problem.value ?? problem.id)?.length ?? 0)),
    describeProblem(problem),
    getSeverity(problem.code),
  );
  result.source = 'Worldbook';
  result.code = problem.code;
  result.relatedInformation = problem.related?.map(({ path, line, column }) =>
    new vscode.DiagnosticRelatedInformation(
      new vscode.Location(
        vscode.Uri.file(join(root, path)),
        new vscode.Position(line - 1, column - 1),
      ),
      path,
    ));
  return result;
}

/** Follows one workspace root. Its diagnostics never mix with those of another root. */
class LiveProject {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('worldbook');
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly changed = new Set<string>();
  private readonly root: string;
  private timer?: NodeJS.Timeout;
  private generation = 0;

  constructor(
    folder: vscode.WorkspaceFolder,
    private readonly indexes: ProjectIndexes,
    private readonly onDidPublish: () => void,
  ) {
    this.root = folder.uri.fsPath;
    // Watch folders too, because moving one may not report the files inside it.
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '**'),
    );
    this.watcher.onDidCreate((uri) => this.schedule(uri));
    this.watcher.onDidDelete((uri) => this.schedule(uri));
    this.watcher.onDidChange((uri) => {
      // Folders also report a change whenever a file inside them does.
      if (/\.(?:md|yaml)$/i.test(uri.path)) {
        this.schedule(uri);
      }
    });
  }

  schedule(uri: vscode.Uri): void {
    const path = relative(this.root, uri.fsPath).replaceAll('\\', '/');
    if (uri.scheme !== 'file' || !path || path.startsWith('../') || /^[a-z]:/i.test(path)) {
      return;
    }
    this.changed.add(path);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), UPDATE_DELAY_MS);
  }

  /** Includes changes that are still waiting for the update delay. */
  current(): Promise<ProjectIndex | undefined> {
    this.flush();
    return this.indexes.get(this.root);
  }

  start(): void {
    this.runInBackground(() => this.indexes.get(this.root));
  }

  rebuild(): Promise<ProjectIndex | undefined> {
    return this.publish(() => this.indexes.rebuild(this.root));
  }

  dispose(): void {
    this.generation++;
    clearTimeout(this.timer);
    this.watcher.dispose();
    this.diagnostics.dispose();
    this.indexes.delete(this.root);
  }

  private flush(): void {
    clearTimeout(this.timer);
    if (this.changed.size) {
      const paths = [...this.changed];
      this.changed.clear();
      this.runInBackground(() => this.indexes.update(this.root, paths));
    }
  }

  private runInBackground(work: () => Promise<ProjectIndex | undefined>): void {
    // The failure is already shown on the configuration file.
    this.publish(work).catch(() => undefined);
  }

  private async publish(
    work: () => Promise<ProjectIndex | undefined>,
  ): Promise<ProjectIndex | undefined> {
    const generation = ++this.generation;
    try {
      const index = await work();
      if (generation === this.generation) {
        this.diagnostics.clear();
        // Setting the same file twice in one call adds up.
        this.diagnostics.set([...index?.problems ?? [], ...index ? checkStory(index) : []]
          .map(({ path, diagnostics }) => [
            vscode.Uri.file(join(this.root, path)),
            diagnostics.map((item) => toDiagnostic(this.root, item)),
          ]));
        if (index?.config.warnings.length) {
          this.diagnostics.set(this.configFile, index.config.warnings.map(toWarning));
        }
        this.onDidPublish();
      }
      return index;
    } catch (error) {
      if (generation === this.generation) {
        this.showFailure(error);
        this.onDidPublish();
      }
      throw error;
    }
  }

  private get configFile(): vscode.Uri {
    return vscode.Uri.file(join(this.root, '.worldbook', 'config.yaml'));
  }

  // Without a usable project, earlier results must not look current.
  private showFailure(error: unknown): void {
    const isConfig = error instanceof ConfigError;
    const message = isConfig
      ? describeConfigError(error)
      : vscode.l10n.t('Worldbook could not index this project. Check the paths and permissions.');
    const diagnostic = new vscode.Diagnostic(
      isConfig && error.place ? toRange(error.place) : new vscode.Range(0, 0, 0, 0), message);
    diagnostic.source = 'Worldbook';
    diagnostic.code = 'project-unavailable';
    this.diagnostics.clear();
    this.diagnostics.set(
      this.configFile, [diagnostic, ...isConfig ? error.warnings.map(toWarning) : []]);
  }
}

/** Keeps the index and diagnostics of every local workspace root up to date. */
export class LiveProjects implements vscode.Disposable {
  private readonly projects = new Map<string, LiveProject>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly updated = new vscode.EventEmitter<void>();
  /** Fires after any index changes, so that views can show current names. */
  readonly onDidUpdate = this.updated.event;
  private readonly indexes = new ProjectIndexes((path) =>
    vscode.workspace.textDocuments.find((doc) =>
      doc.isDirty && doc.uri.scheme === 'file' && doc.uri.fsPath === path)?.getText());

  constructor() {
    const { workspace } = vscode;
    const schedule = ({ uri }: vscode.TextDocument) => {
      if (/\.md$/i.test(uri.path)) {
        this.schedule(uri);
      }
    };
    this.subscriptions.push(
      this.updated,
      workspace.onDidChangeTextDocument(({ document }) => schedule(document)),
      // Closing a file without saving discards its unsaved text.
      workspace.onDidCloseTextDocument(schedule),
      workspace.onDidChangeWorkspaceFolders(({ added, removed }) => {
        removed.forEach((folder) => this.remove(folder));
        added.forEach((folder) => this.add(folder));
      }),
    );
    workspace.workspaceFolders?.forEach((folder) => this.add(folder));
  }

  /** Reports a changed file without waiting for the file watcher. */
  schedule(uri: vscode.Uri): void {
    this.projects.forEach((project) => project.schedule(uri));
  }

  async current(folder: vscode.WorkspaceFolder): Promise<ProjectIndex | undefined> {
    return this.projects.get(folder.uri.toString())?.current();
  }

  async rebuild(folder: vscode.WorkspaceFolder): Promise<ProjectIndex | undefined> {
    return this.projects.get(folder.uri.toString())?.rebuild();
  }

  dispose(): void {
    this.subscriptions.forEach((item) => item.dispose());
    this.projects.forEach((project) => project.dispose());
    this.projects.clear();
  }

  private add(folder: vscode.WorkspaceFolder): void {
    const key = folder.uri.toString();
    if (folder.uri.scheme === 'file' && !this.projects.has(key)) {
      const project = new LiveProject(folder, this.indexes, () => this.updated.fire());
      this.projects.set(key, project);
      project.start();
    }
  }

  private remove(folder: vscode.WorkspaceFolder): void {
    const key = folder.uri.toString();
    this.projects.get(key)?.dispose();
    this.projects.delete(key);
  }
}
