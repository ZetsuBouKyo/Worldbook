import * as vscode from 'vscode';
import type { SourcePosition } from '../core/entry-parser';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { PROGRESS_STATES } from '../core/story-fields';
import type { ClueRole, Scene, SceneList } from '../core/story-fields';
import { findDeadlocks, findReadings, listChapters } from '../narrative/reading-order';
import type { Seen } from '../narrative/reading-order';
import {
  checkRequirements, findAppearances, findFirstReveals, getScenePosition,
} from '../narrative/scenes';
import type { Appearance, Requirement } from '../narrative/scenes';
import { findStoryOrder, hasStoryOrder } from '../narrative/story-order';
import { describeStoryline } from '../narrative/storylines';
import { findDocumentEntry } from './active-entry';
import type { ProjectEntry } from './active-entry';
import { getEntryLabel, getTypeLabel } from './entry-label';
import type { LiveProjects } from './live-projects';

interface StoryGroup {
  kind: 'group';
  label: string;
  isCollapsed?: true;
  children: StoryNode[];
}

interface StoryMessage {
  kind: 'message';
  label: string;
  icon: 'info' | 'warning' | 'check' | 'question';
  children?: StoryNode[];
}

interface StoryItem extends ProjectEntry {
  kind: 'item';
  label: string;
  description: string;
  position: SourcePosition;
}

export type StoryNode = StoryGroup | StoryMessage | StoryItem;

function describeSeen(seen: Seen): string {
  const { l10n } = vscode;
  return {
    always: l10n.t('Certainly read'), maybe: l10n.t('Maybe read'), never: l10n.t('Not read yet'),
  }[seen];
}

function describeRole(role: ClueRole): string {
  const { l10n } = vscode;
  return {
    plants: l10n.t('Plants'), hints: l10n.t('Hints'), pays_off: l10n.t('Resolves'),
  }[role];
}

function describeList(list: SceneList): string {
  const { l10n } = vscode;
  switch (list) {
    case 'events':
      return l10n.t('Happens here');
    case 'mentions':
      return l10n.t('Only mentioned');
    case 'reveals':
      return l10n.t('Revealed here');
    default:
      return describeRole(list);
  }
}

function describeProgress(progress: unknown): string {
  const { l10n } = vscode;
  const labels: Record<(typeof PROGRESS_STATES)[number], string> = {
    planned: l10n.t('Planned'), planted: l10n.t('Clues planted'),
    partial: l10n.t('Partly revealed'), resolved: l10n.t('Resolved'),
    open: l10n.t('Left open on purpose'), dropped: l10n.t('Dropped'),
  };
  const state = PROGRESS_STATES.find((item) => item === progress);
  return state ? labels[state] : typeof progress === 'string' ? progress : '';
}

function getSceneLabel(scene: Scene, position: number): string {
  return scene.heading?.text ?? vscode.l10n.t('Scene {0}', position + 1);
}

/** Shows the place of the entry in the active editor within the story and for its readers. */
export class StoryView implements vscode.TreeDataProvider<StoryNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private document = vscode.window.activeTextEditor?.document;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    const view = vscode.window.createTreeView('worldbook.story', { treeDataProvider: this });
    context.subscriptions.push(
      this.changed,
      view,
      projects.onDidUpdate(() => this.changed.fire()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last entry while the focus is in a panel or this view.
        if (editor) {
          this.document = editor.document;
          this.changed.fire();
        }
      }),
    );
  }

  async getChildren(node?: StoryNode): Promise<StoryNode[]> {
    if (node) {
      return node.kind === 'item' ? [] : node.children ?? [];
    }
    const found = await findDocumentEntry(this.projects, this.document);
    return found
      ? [
          ...this.listScenes(found), ...this.listRequirements(found), ...this.listReadings(found),
          ...this.listStoryline(found), ...this.listAppearances(found), ...this.listOrder(found),
        ]
      : [];
  }

  getTreeItem(node: StoryNode): vscode.TreeItem {
    const { ThemeIcon, TreeItem, TreeItemCollapsibleState: State } = vscode;
    if (node.kind === 'group') {
      return new TreeItem(node.label, node.isCollapsed ? State.Collapsed : State.Expanded);
    }
    if (node.kind === 'message') {
      const item = new TreeItem(node.label, node.children?.length ? State.Expanded : State.None);
      item.tooltip = node.label;
      item.iconPath = new ThemeIcon(node.icon);
      return item;
    }
    const { entry, folder, position } = node;
    const item = new TreeItem(node.label);
    item.description = node.description;
    item.tooltip = entry.path;
    item.contextValue = 'entry';
    const start = new vscode.Position(position.line - 1, position.column - 1);
    item.command = {
      command: 'vscode.open',
      title: vscode.l10n.t('Open source'),
      arguments: [
        vscode.Uri.joinPath(folder.uri, entry.path),
        { selection: new vscode.Range(start, start) },
      ],
    };
    return item;
  }

  private group(label: string, children: StoryNode[], isCollapsed?: true): StoryNode[] {
    return children.length
      ? [{
          kind: 'group', label: label + ' (' + children.length + ')', children,
          ...(isCollapsed ? { isCollapsed } : {}),
        }]
      : [];
  }

  private item(
    { folder, index }: ProjectEntry, entry: IndexedEntry, description?: string,
    position: SourcePosition = entry.idPosition, label = getEntryLabel(entry),
  ): StoryItem {
    return {
      kind: 'item', folder, index, entry, label, position,
      description: description ?? getTypeLabel(entry, index) ?? '',
    };
  }

  private sceneItem(
    project: ProjectEntry, { chapter, scene, position }: Omit<Appearance, 'list'>, notes: string[],
  ): StoryItem {
    return this.item(project, chapter,
      [getEntryLabel(chapter), ...notes, scene.scope].filter(Boolean).join(' · '),
      getScenePosition({ chapter, scene }), getSceneLabel(scene, position));
  }

  private listScenes(project: ProjectEntry): StoryNode[] {
    const { entry, index } = project;
    const nameOf = (id: string) => {
      const matches = index.entriesById.get(id);
      return matches?.length === 1 ? getEntryLabel(matches[0]!) : id;
    };
    return this.group(vscode.l10n.t('Scenes, in reading order'),
      (entry.story?.scenes ?? []).map((scene, position) => this.item(project, entry,
        [...[...scene.events, ...scene.mentions, ...scene.reveals].map(({ id }) => nameOf(id)),
          scene.scope].filter(Boolean).join(' · '),
        getScenePosition({ chapter: entry, scene }), getSceneLabel(scene, position))));
  }

  private describeRequirement(
    project: ProjectEntry, { text, entry, list, isCertain, shown }: Requirement, hasLists: boolean,
  ): StoryNode {
    const { l10n } = vscode;
    const way = hasLists && list ? ' (' + getEntryLabel(list) + ')' : '';
    if (!entry) {
      return { kind: 'message', icon: 'question', label: l10n.t('Not checked: {0}', text) };
    }
    const name = getEntryLabel(entry) + way;
    return {
      kind: 'message',
      icon: isCertain ? 'check' : 'warning',
      label: isCertain
        ? l10n.t('Readers know: {0}', name)
        : shown.length
          ? l10n.t('Readers may not know: {0}', name)
          : l10n.t('No scene shows: {0}', name),
      children: shown.map((place) => this.sceneItem(project, place, [describeSeen(place.seen)])),
    };
  }

  private listRequirements(project: ProjectEntry): StoryNode[] {
    const { l10n } = vscode;
    const { entry, index } = project;
    const requirements = checkRequirements(index, entry);
    const hasLists = new Set(requirements.map(({ list }) => list)).size > 1;
    const note = entry.story?.unlockNote;
    return [
      ...(note
        ? [{ kind: 'message' as const, icon: 'info' as const,
            label: l10n.t('Also needed to unlock: {0}', note) }]
        : []),
      ...this.group(l10n.t('Must be known before'),
        requirements.map((item) => this.describeRequirement(project, item, hasLists))),
    ];
  }

  private listReadings(project: ProjectEntry): StoryNode[] {
    const { l10n } = vscode;
    const { entry, index } = project;
    if (!entry.story) {
      return [];
    }
    const readings = findReadings(index, entry);
    if (!readings.length) {
      const isListed = findDeadlocks(index).some(({ chapters }) => chapters.includes(entry));
      return [{
        kind: 'message', icon: 'warning',
        label: isListed
          ? l10n.t('Readers can never start this chapter. See the Problems panel.')
          : l10n.t('Readers can never start this chapter, because an earlier one is blocked.'),
      }];
    }
    const others = listChapters(index).filter((chapter) => chapter !== entry);
    return readings.flatMap(({ list, getSeen }) => {
      const groups = (['always', 'maybe', 'never'] as const).flatMap((seen) =>
        this.group(describeSeen(seen), others.filter((chapter) => getSeen(chapter) === seen)
          .map((chapter) => this.item(project, chapter)), true));
      return list
        ? this.group(l10n.t('Before this chapter, in {0}', getEntryLabel(list)), groups)
        : this.group(l10n.t('Before this chapter'), groups);
    });
  }

  private listStoryline(project: ProjectEntry): StoryNode[] {
    const { l10n } = vscode;
    const { entry, index } = project;
    if (entry.type !== 'storyline') {
      return [];
    }
    const { clues, issues, early } = describeStoryline(index, entry);
    const progress = describeProgress(entry.fields.progress);
    const issueLabels = {
      unresolved: l10n.t('Nothing resolves it yet.'),
      unplanted: l10n.t('It is resolved, but has no clues.'),
      early: l10n.t('Readers may see the end before any clue.'),
    };
    return [
      ...(progress
        ? [{ kind: 'message' as const, icon: 'info' as const,
            label: l10n.t('Progress: {0}', progress) }]
        : []),
      ...issues.map((issue): StoryNode =>
        ({ kind: 'message', icon: 'warning', label: issueLabels[issue] })),
      ...(['plants', 'hints', 'pays_off'] as const).flatMap((role) =>
        this.group(describeRole(role), clues.filter((clue) => clue.role === role).map((clue) => {
          const notes = early.includes(clue) ? [l10n.t('May be read first')] : [];
          return clue.scene && clue.position !== undefined
            ? this.sceneItem(project,
                { chapter: clue.entry, scene: clue.scene, position: clue.position }, notes)
            : this.item(project, clue.entry, undefined, clue);
        }))),
    ];
  }

  private listAppearances(project: ProjectEntry): StoryNode[] {
    const { l10n } = vscode;
    const { entry, index } = project;
    if (entry.type === 'storyline') {
      return [];
    }
    const appearances = findAppearances(index, entry);
    const first = findFirstReveals(index, entry);
    return [
      ...this.group(l10n.t('First revealed'), first.map((place) =>
        this.sceneItem(project, place, []))),
      ...(!first.length && entry.type === 'fact' && listChapters(index).length
        ? [{ kind: 'message' as const, icon: 'info' as const, label: l10n.t('Not revealed yet') }]
        : []),
      ...this.group(l10n.t('Shown in scenes'), appearances.map((place) =>
        this.sceneItem(project, place, [describeList(place.list)]))),
    ];
  }

  private listOrder(project: ProjectEntry): StoryNode[] {
    const { l10n } = vscode;
    const { entry, index } = project;
    if (!hasStoryOrder(index, entry.type)) {
      return [];
    }
    const { earlier, later, possible, excluded, undecided } = findStoryOrder(index, entry);
    const list = (entries: IndexedEntry[]) => entries.map((item) => this.item(project, item, ''));
    return [
      ...this.group(l10n.t('Happens earlier, nearest first'), list(earlier)),
      ...this.group(l10n.t('Happens later, nearest first'), list(later)),
      ...this.group(l10n.t('May happen later, depending on the line'), list(possible)),
      ...this.group(l10n.t('Only happens in other lines'), list(excluded), true),
      ...this.group(l10n.t('Order not decided'), list(undecided), true),
    ];
  }
}
