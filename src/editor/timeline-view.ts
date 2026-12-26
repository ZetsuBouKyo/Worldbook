import { randomBytes } from 'node:crypto';
import { relative } from 'node:path';
import * as vscode from 'vscode';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { buildEventTimeline, listParticipants } from '../narrative/event-timeline';
import type { EventTimeline, TimelineFilter } from '../narrative/event-timeline';
import { findStoryOrder, hasStoryOrder } from '../narrative/story-order';
import { getEntryLabel } from './entry-label';
import type { LiveProjects } from './live-projects';
import { layOutGroup } from './timeline-layout';
import { renderTimelinePage } from './timeline-page';
import type { TimelineCard, TimelineContent, TimelineSection } from './timeline-page';

interface Project {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
}

function describeSections(index: ProjectIndex, timeline: EventTimeline): TimelineSection[] {
  const { l10n } = vscode;
  const toCard = (entry: IndexedEntry, note?: string): TimelineCard => ({
    path: entry.path,
    label: getEntryLabel(entry),
    detail: [note, ...listParticipants(index, entry).map(getEntryLabel)].filter(Boolean).join(' · '),
  });
  const { groups, undecided, circles } = timeline;
  return [
    ...(circles.length ? [{
      title: l10n.t('The order goes in a circle'),
      hint: l10n.t('These events cannot be placed. The Problems panel shows which fields to change.'),
      cards: circles.map(({ entry, isInside }) => toCard(entry,
        isInside ? l10n.t('In the circle') : l10n.t('After the circle'))),
    }] : []),
    ...groups.map((group, position) => ({
      title: groups.length > 1
        ? l10n.t('Connected events {0}', position + 1) : l10n.t('Connected events'),
      hint: [
        l10n.t('From early to late. Only events along the same lines have a certain order.'),
        ...(group.links.some(({ isBranch }) => isBranch)
          ? [l10n.t('Dashed lines lead to events of which only one happens.')] : []),
        ...(group.loops.length
          ? [l10n.t('Dotted lines lead from the end of a loop back to its start.')] : []),
      ].join(' '),
      cards: group.layers.flat().map((entry) => toCard(entry,
        group.loops.some(({ later }) => later === entry) ? l10n.t('Start of the loop') : undefined)),
      layout: layOutGroup(group),
    })),
    ...(undecided.length ? [{
      title: l10n.t('Order not decided'),
      hint: l10n.t('Nothing connects these with the other events shown here.'),
      cards: undecided.map((entry) => toCard(entry)),
    }] : []),
  ];
}

/** Shows the events of a project from early to late. It never changes a file. */
export class TimelineView {
  private panel?: vscode.WebviewPanel;
  private document = vscode.window.activeTextEditor?.document;
  private column = vscode.window.activeTextEditor?.viewColumn;
  private generation = 0;
  private filter: TimelineFilter = {};
  private content?: TimelineContent;
  private folder?: vscode.WorkspaceFolder;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(
      { dispose: () => this.panel?.dispose() },
      vscode.commands.registerCommand('worldbook.showTimeline', () => this.open()),
      projects.onDidUpdate(() => this.refreshInBackground()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last event while the focus is in the timeline or another panel.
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

  /** Chooses the events to show. IDs that are not offered count as no choice. */
  async setFilter(filter: TimelineFilter): Promise<TimelineContent | undefined> {
    this.filter = filter;
    return this.refresh();
  }

  /** Opens an event that is currently shown. */
  async openEvent(path: string): Promise<void> {
    const { folder, content } = this;
    const index = folder && await this.projects.current(folder);
    const entry = index?.entries.find((item) => item.path === path);
    const isShown = content?.sections.some(({ cards }) => cards.some((card) => card.path === path));
    if (!folder || !entry || !isShown) {
      return;
    }
    const { line, column } = entry.idPosition;
    const start = new vscode.Position(line - 1, column - 1);
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(folder.uri, path), {
      viewColumn: this.column ?? vscode.ViewColumn.One,
      selection: new vscode.Range(start, start),
    });
  }

  /** Updates the panel. Resolves to undefined when it is closed or a newer update started. */
  async refresh(): Promise<TimelineContent | undefined> {
    const generation = ++this.generation;
    if (!this.panel) {
      return undefined;
    }
    const project = await this.findProject();
    if (!this.panel || generation !== this.generation) {
      return undefined;
    }
    const content = this.describe(project);
    this.folder = project?.folder;
    if (JSON.stringify(content) !== JSON.stringify(this.content)) {
      this.content = content;
      this.send();
    }
    return content;
  }

  /** Uses the project of the open file. Without one, only a single project leaves no doubt. */
  private async findProject(): Promise<Project | undefined> {
    const { workspace } = vscode;
    const own = this.document && workspace.getWorkspaceFolder(this.document.uri);
    const found = await Promise.all((own ? [own] : workspace.workspaceFolders ?? [])
      .map(async (folder) => {
        const index = await this.projects.current(folder).catch(() => undefined);
        return index ? [{ folder, index }] : [];
      }));
    const projects = found.flat();
    return projects.length === 1 ? projects[0] : undefined;
  }

  private describe(project: Project | undefined): TimelineContent {
    const { l10n } = vscode;
    const empty: TimelineContent = {
      notice: '', summary: '', characters: [], storylines: [], character: '', storyline: '',
      sections: [], current: '', undecided: [], possible: [], excluded: [],
    };
    if (!project) {
      return { ...empty, notice: l10n.t('Open a file of a Worldbook project to see its events.') };
    }
    const { folder, index } = project;
    let timeline = buildEventTimeline(index, this.filter);
    const has = (entries: readonly IndexedEntry[], id: string | undefined) =>
      id !== undefined && entries.some((entry) => entry.id === id) ? id : undefined;
    const character = has(timeline.characters, this.filter.character);
    const storyline = has(timeline.storylines, this.filter.storyline);
    if (character !== this.filter.character || storyline !== this.filter.storyline) {
      // The project changed, or the choice no longer belongs to any event.
      this.filter = { ...(character ? { character } : {}), ...(storyline ? { storyline } : {}) };
      timeline = buildEventTimeline(index, this.filter);
    }
    const { total, shown } = timeline;
    if (!total) {
      return { ...empty, notice: l10n.t('This project has no events yet.') };
    }
    const sections = describeSections(index, timeline);
    const path = this.document &&
      relative(folder.uri.fsPath, this.document.uri.fsPath).replaceAll('\\', '/');
    const current = index.entries.find((entry) => entry.path === path && entry.type === 'event');
    const paths = new Set(sections.flatMap(({ cards }) => cards.map((card) => card.path)));
    const isShown = current && paths.has(current.path);
    const order = isShown ? findStoryOrder(index, current) : undefined;
    const listShown = (entries: readonly IndexedEntry[] = []) =>
      entries.map((entry) => entry.path).filter((other) => paths.has(other));
    const toOptions = (entries: readonly IndexedEntry[]) =>
      [...new Map(entries.map((entry) => [entry.id, getEntryLabel(entry)]))]
        .map(([id, label]) => ({ id, label }));
    return {
      notice: shown ? '' : l10n.t('No event fits both filters.'),
      summary: [
        l10n.t('{0} of {1} events', shown, total),
        ...(current && !isShown ? [l10n.t('The open event is hidden by the filters.')] : []),
        ...(hasStoryOrder(index, 'event')
          ? [] : [l10n.t('The configuration has no field for the order of events.')]),
      ].join(' · '),
      characters: toOptions(timeline.characters),
      storylines: toOptions(timeline.storylines),
      character: character ?? '',
      storyline: storyline ?? '',
      sections,
      current: isShown ? current.path : '',
      undecided: listShown(order?.undecided), possible: listShown(order?.possible),
      excluded: listShown(order?.excluded),
    };
  }

  private async open(): Promise<TimelineContent | undefined> {
    if (this.panel) {
      this.panel.reveal(undefined, true);
      return this.refresh();
    }
    const panel = vscode.window.createWebviewPanel(
      'worldbook.timeline', vscode.l10n.t('Event timeline'),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] },
    );
    this.panel = panel;
    this.content = undefined;
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      this.receive(message).catch(() => vscode.window.showErrorMessage(
        vscode.l10n.t('Worldbook could not open this file. Check its permissions.')));
    });
    panel.webview.html = renderTimelinePage(randomBytes(16).toString('hex'));
    return this.refresh();
  }

  private send(): void {
    if (this.content) {
      void this.panel?.webview.postMessage(this.content);
    }
  }

  private async receive(message: unknown): Promise<void> {
    const { action, path, character, storyline } = (message ?? {}) as Record<string, unknown>;
    if (action === 'ready') {
      // The page starts empty again whenever its tab was hidden.
      this.send();
    } else if (action === 'open' && typeof path === 'string') {
      await this.openEvent(path);
    } else if (action === 'filter') {
      await this.setFilter({
        ...(character && typeof character === 'string' ? { character } : {}),
        ...(storyline && typeof storyline === 'string' ? { storyline } : {}),
      });
    }
  }

  private refreshInBackground(): void {
    this.refresh().catch(() => {
      void vscode.window.showErrorMessage(vscode.l10n.t('Worldbook could not update the timeline.'));
    });
  }
}
