import * as vscode from 'vscode';
import { registerCharacterCommands } from './editor/character-commands';
import { registerContextCommands } from './editor/context-commands';
import { ContextView } from './editor/context-view';
import { registerEntryHints } from './editor/entry-hints';
import { EntryPreview } from './editor/entry-preview';
import { GraphView } from './editor/graph-view';
import { HandoffService, registerHandoffCommands } from './editor/handoff-commands';
import { ImpactView } from './editor/impact-view';
import { LiveProjects } from './editor/live-projects';
import { registerMaintenanceCommands } from './editor/maintenance-commands';
import { registerMemoCommands } from './editor/memo-commands';
import { registerProjectCommands } from './editor/project-commands';
import { registerProposalCommands } from './editor/proposal-commands';
import { ProposalReview, registerProposalReview } from './editor/proposal-review';
import { ProposalView } from './editor/proposal-view';
import { QueryPreview } from './editor/query-preview';
import { registerReferenceProviders } from './editor/reference-providers';
import { RelatedView } from './editor/related-view';
import { StoryView } from './editor/story-view';
import { registerTaskCommands } from './editor/task-commands';
import { TimelineView } from './editor/timeline-view';

/** Views exposed so that host tests can read what they show. */
export interface WorldbookViews {
  related: RelatedView;
  story: StoryView;
  impact: ImpactView;
  proposals: ProposalView;
  review: ProposalReview;
  background: ContextView;
  handoff: HandoffService;
  preview: EntryPreview;
  timeline: TimelineView;
  graph: GraphView;
  queries: QueryPreview;
  /** Entry point for the built-in Markdown extension. */
  extendMarkdownIt: QueryPreview['extendMarkdownIt'];
}

export function activate(context: vscode.ExtensionContext): WorldbookViews {
  const projects = new LiveProjects();
  registerProjectCommands(context, projects);
  registerCharacterCommands(context, projects);
  registerMemoCommands(context);
  registerReferenceProviders(context, projects);
  registerEntryHints(context, projects);
  const background = new ContextView(context, projects);
  const related = new RelatedView(context, projects, background);
  const story = new StoryView(context, projects);
  const impact = new ImpactView(context, projects);
  registerMaintenanceCommands(context, projects, impact);
  registerContextCommands(context, background, projects);
  registerTaskCommands(context, background);
  const handoff = new HandoffService(background);
  registerHandoffCommands(context, handoff);
  registerProposalCommands(context, background);
  const proposals = new ProposalView(context, projects);
  const review = new ProposalReview(projects, proposals, impact);
  registerProposalReview(context, review);
  const queries = new QueryPreview(context, projects);
  const preview = new EntryPreview(context, projects, queries);
  const timeline = new TimelineView(context, projects);
  const graph = new GraphView(context, projects);
  context.subscriptions.push(
    projects,
    vscode.commands.registerCommand('worldbook.openGuide', () =>
      vscode.commands.executeCommand('markdown.showPreview',
        vscode.Uri.joinPath(context.extensionUri, 'docs', 'guide.md'))),
    vscode.commands.registerCommand('worldbook.showStatus', () => {
      const message = vscode.l10n.t('Worldbook is active.');
      void vscode.window.showInformationMessage(message);
      return message;
    }),
  );
  return {
    related, story, impact, proposals, review, background, handoff, preview, timeline, graph,
    queries,
    extendMarkdownIt: queries.extendMarkdownIt,
  };
}
