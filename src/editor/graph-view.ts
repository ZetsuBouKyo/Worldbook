import { randomBytes } from 'node:crypto';
import { relative } from 'node:path';
import * as vscode from 'vscode';
import { describeNumbers } from '../context/number-text';
import { describeRelation } from '../context/relation-text';
import { getKind, isInCategory, listCategoryFilters } from '../core/relation-kinds';
import type { CategoryFilter } from '../core/relation-kinds';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { GROUP_TYPE, isMembership } from '../narrative/groups';
import { createInheritance } from '../narrative/inherited';
import { listCharacterNumbers } from '../narrative/numbers';
import {
  buildRelationGraph, countTypes, isCharacterType, listCenterTypes,
} from '../narrative/relation-graph';
import type { BrokenCause, GraphLine, RelationGraph } from '../narrative/relation-graph';
import { findEnds, getNature } from '../narrative/relation-state';
import type { RelationState } from '../narrative/relation-state';
import { findRelationships } from '../narrative/relations';
import { createTimeline, listPositionTypes } from '../narrative/story-position';
import type { Timeline } from '../narrative/story-position';
import { describeCategory, describeRelationState } from './context-labels';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { pickEntry } from './entry-picker';
import { layOutGraph, measureLabel } from './graph-layout';
import type { GraphArrangement } from './graph-layout';
import { renderGraphPage } from './graph-page';
import type { GraphContent, GraphDetails, GraphMode, GraphRow } from './graph-page';
import type { LiveProjects } from './live-projects';
import {
  describeInheritedNumbers, describeNumberSource, describeTime, getInheritedLabel,
} from './related-view';

interface Project {
  folder: vscode.WorkspaceFolder;
  index: ProjectIndex;
}

/** An entry that the author chose. The path tells whether its file still exists. */
interface Choice {
  id: string;
  path: string;
}

/** A middle that was shown. The whole project has no choice. */
interface Place {
  mode: GraphMode;
  choice?: Choice;
}

/** A card by its path, or a line by its key. */
export interface GraphSelection {
  path?: string;
  line?: string;
}

const MAX_LABEL = 150;
const MAX_PLACES = 50;

/** From the most to the least certain. */
const RANKS: readonly RelationState['state'][] =
  ['active', 'undecided', 'later', 'possible', 'ended', 'excluded'];

const getRank = ({ relations, inner }: GraphLine) =>
  Math.min(...[...relations, ...inner].map(({ state }) => state ? RANKS.indexOf(state.state) : 0));

/** Says in words what the kind of line shows, for all but the usual state. */
function describeMark(state: RelationState | undefined): string {
  return !state || state.state === 'active' && !state.endsHere
    ? '' : state.endsHere ? vscode.l10n.t('Ends here') : describeRelationState(state);
}

/** Relations of members who are hidden behind a folded group. */
const describeInner = (count: number) => count === 1
  ? vscode.l10n.t('1 relation inside') : vscode.l10n.t('{0} relations inside', count);

function describeKinds({ relations, inner }: GraphLine): string {
  const { l10n } = vscode;
  return [...new Set([
    ...relations.map(({ entry, state }) => {
      const [name, mark] = [getKind(entry) ?? getEntryLabel(entry), describeMark(state)];
      return mark ? l10n.t('{0} ({1})', name, mark) : name;
    }),
    ...(inner.length ? [describeInner(inner.length)] : []),
  ])].join(l10n.t(', '));
}

function describeLine(line: GraphLine): string {
  const { ends: [first, second], toFirst, toSecond } = line;
  const arrow = toFirst && toSecond ? '↔' : toSecond ? '→' : '←';
  return getEntryLabel(first) + ' ' + arrow + ' ' + getEntryLabel(second) + ' · ' +
    describeKinds(line);
}

/** The best text first. Without room for it, the number of relations tells that there are more. */
function listLabels(line: GraphLine): string[] {
  const { l10n } = vscode;
  const all = [...line.relations, ...line.inner];
  const { length } = all;
  const kinds = describeKinds(line);
  const mark = describeMark(all.find(({ state }) =>
    state && RANKS.indexOf(state.state) === getRank(line))?.state);
  const count = length === 1 ? l10n.t('1 relation') : l10n.t('{0} relations', length);
  return [
    ...(measureLabel(kinds) <= MAX_LABEL ? [kinds] : []),
    mark ? l10n.t('{0} ({1})', count, mark) : count,
  ];
}

function describeCause(cause: BrokenCause): string {
  const { l10n } = vscode;
  return {
    empty: l10n.t('One end is not filled in'),
    missing: l10n.t('One end was not found'),
    repeated: l10n.t('The ID of one end is used by more than one entry'),
    same: l10n.t('Both ends are the same'),
  }[cause];
}

/** Everything between two ends, including what the graph hides at the story position. */
function describePair(
  index: ProjectIndex, { ends: [first, second], key, inner }: GraphLine, getTime?: Timeline,
): GraphDetails {
  const { env, l10n } = vscode;
  const [a, b] = [getEntryLabel(first), getEntryLabel(second)];
  const relations = findRelationships(index, first)
    .filter(({ others }) => others.includes(second)).map((item): GraphRow => {
      const { entry, isOutgoing } = item;
      const nature = getNature(index, entry);
      return {
        path: entry.path,
        text: describeRelation(isOutgoing ? a : b, isOutgoing ? b : a, nature, undefined, env.language),
        note: [
          ...describeTime(item, index, getTime), getEntryLabel(entry),
          entry.status === 'spec' ? undefined : entry.status,
        ].filter(Boolean).join(' · '),
      };
    });
  const numbers = listCharacterNumbers(index, first, getTime)
    .filter(({ other }) => other === second).map((item): GraphRow => ({
      path: item.source.path,
      text: { from: a + ' → ' + b, to: b + ' → ' + a, both: a + ' ↔ ' + b }[item.direction] +
        l10n.t(', ') + describeNumbers([item], env.language),
      note: describeNumberSource(item),
    }));
  // Relations of hidden members name who they are about.
  const hidden = inner.flatMap(({ entry, state }): GraphRow[] => {
    const ends = findEnds(index, entry);
    return ends ? [{
      path: entry.path,
      text: describeRelation(ends.from.map(getEntryLabel).join(', '),
        ends.to.map(getEntryLabel).join(', '), getNature(index, entry), undefined, env.language),
      note: [l10n.t('Inside the group'), describeMark(state), getEntryLabel(entry)]
        .filter(Boolean).join(' · '),
    }] : [];
  });
  return { title: a + ' – ' + b, line: key, rows: [...relations, ...hidden, ...numbers] };
}

/** The lines of a card, and what no line shows: its groups, and what it takes over from them. */
function describeCharacter(
  index: ProjectIndex, entry: IndexedEntry, lines: readonly GraphLine[], canCenter: boolean,
  category: CategoryFilter | undefined, getTime?: Timeline,
): GraphDetails {
  const { env, l10n } = vscode;
  const name = getEntryLabel(entry);
  const memberships = findRelationships(index, entry)
    .filter((item) => item.isOutgoing && isMembership(index, item.entry)).map((item): GraphRow => ({
      path: item.entry.path,
      text: describeRelation(name, item.others.map(getEntryLabel).join(', '),
        getNature(index, item.entry), undefined, env.language),
      note: [...describeTime(item, index, getTime), getEntryLabel(item.entry)].join(' · '),
    }));
  const inherited = createInheritance(index, { getTime }).findInherited(entry)
    .filter((item) => isInCategory(index.config, item.entry, category)).map((item): GraphRow => {
      const nature = { ...getNature(index, item.entry), isMutual: item.isMutual ?? false };
      const other = getInheritedLabel(item);
      const numbers = describeInheritedNumbers(index, item, getTime);
      return {
        path: item.entry.path,
        text: describeRelation(item.isOutgoing ? name : other, item.isOutgoing ? other : name,
          nature, undefined, env.language) + (numbers && l10n.t(', ') + numbers),
        note: [
          l10n.t('through {0}', getEntryLabel(item.group)), ...describeTime(item, index, getTime),
          getEntryLabel(item.entry),
        ].join(' · '),
      };
    });
  return {
    title: name, path: entry.path, ...(canCenter ? { canCenter } : {}),
    rows: [
      ...lines.filter(({ ends }) => ends.includes(entry))
        .map((line) => ({ line: line.key, text: describeLine(line), note: '' })),
      ...memberships, ...inherited,
    ],
  };
}

function describeSummary(
  index: ProjectIndex, graph: RelationGraph, shown: readonly IndexedEntry[], lines: number,
): string[] {
  const { l10n } = vscode;
  const { characterCount, otherCounts, lineCount, hiddenCount, unrelatedCount } = graph;
  const characters = shown.filter(({ type }) => isCharacterType(index, type)).length;
  const counts = countTypes(shown);
  const others = [...otherCounts].map(([type, count]) => {
    const label = index.config.types.find(({ key }) => key === type)?.label ?? type;
    const number = counts.get(type) ?? 0;
    return number < count
      ? l10n.t('{0}: {1} of {2}', label, number, count) : l10n.t('{0}: {1}', label, number);
  });
  const total = [characterCount, ...otherCounts.values()].reduce((sum, count) => sum + count, 0);
  return [
    characters < characterCount
      ? l10n.t('{0} of {1} characters', characters, characterCount)
      : l10n.t('Characters: {0}', characters),
    ...others,
    lines < lineCount ? l10n.t('{0} of {1} lines', lines, lineCount) : l10n.t('Lines: {0}', lines),
    ...(shown.length < total || lines < lineCount
      ? [l10n.t('The graph is limited so that it stays readable. Choose a middle to see the others.')]
      : []),
    ...(hiddenCount
      ? [l10n.t('Hidden because they do not hold at the story position: {0}', hiddenCount)] : []),
    ...(unrelatedCount ? [l10n.t('Characters without a line: {0}', unrelatedCount)] : []),
  ];
}

/** Draws how the characters of a project relate to each other. It never changes a file. */
export class GraphView {
  private panel?: vscode.WebviewPanel;
  private document = vscode.window.activeTextEditor?.document;
  private column = vscode.window.activeTextEditor?.viewColumn;
  private generation = 0;
  private folder?: vscode.WorkspaceFolder;
  private mode: GraphMode = 'follow';
  /** The middle that the author chose, and the last file that could be one. */
  private chosen?: Choice;
  private followed?: Choice;
  private position?: Choice;
  /** The middles in the order in which they were shown, and which of them is shown now. */
  private places: Place[] = [];
  private placeAt = -1;
  /** After going back, the open file waits until the author opens another one. */
  private isHeld = false;
  private isWide = false;
  private showsAll = false;
  private hasFrames = false;
  private arrangement: GraphArrangement = 'rings';
  private category?: CategoryFilter;
  /** Paths of the groups that the author folded. */
  private folded = new Set<string>();
  private selection: GraphSelection = {};
  /** Says why a choice was dropped, until the next choice. */
  private message = '';
  private content?: GraphContent;

  constructor(context: vscode.ExtensionContext, private readonly projects: LiveProjects) {
    context.subscriptions.push(
      { dispose: () => this.panel?.dispose() },
      vscode.commands.registerCommand('worldbook.showRelationGraph', () => this.open()),
      vscode.commands.registerCommand('worldbook.graphBack', () => this.go(-1)),
      vscode.commands.registerCommand('worldbook.graphForward', () => this.go(1)),
      projects.onDidUpdate(() => this.refreshInBackground()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        // Keep the last file while the focus is in the graph or another panel.
        if (editor?.document.uri.scheme === 'file') {
          this.isHeld &&= editor.document.uri.toString() === this.document?.uri.toString();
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

  /** Follows the open file, or shows the whole project. */
  async setMode(mode: Exclude<GraphMode, 'entry'>): Promise<GraphContent | undefined> {
    this.mode = mode;
    this.isHeld = false;
    return this.change();
  }

  /** Shows the middle before or after this one again. Without one, nothing changes. */
  async go(step: -1 | 1): Promise<GraphContent | undefined> {
    const index = this.folder && await this.projects.current(this.folder);
    const at = index && this.findStep(index, step);
    const place = at === undefined ? undefined : this.places[at];
    if (at === undefined || !place) {
      return this.refresh();
    }
    this.placeAt = at;
    this.mode = place.mode;
    this.isHeld = true;
    if (place.mode === 'entry') {
      this.chosen = place.choice;
    } else if (place.mode === 'follow') {
      this.followed = place.choice;
    }
    return this.change();
  }

  /** Keeps an entry in the middle, whatever the author opens. */
  async setCenter(path: string): Promise<GraphContent | undefined> {
    const index = this.folder && await this.projects.current(this.folder);
    const entry = index?.entries.find((item) => item.path === path);
    if (index && entry && listCenterTypes(index).includes(entry.type ?? '')) {
      this.chosen = { id: entry.id, path };
      this.mode = 'entry';
    }
    return this.change();
  }

  /** Chooses the event or chapter at which the relations are shown, or none. */
  async setPosition(path?: string): Promise<GraphContent | undefined> {
    const index = this.folder && await this.projects.current(this.folder);
    const entry = index?.entries.find((item) => item.path === path);
    this.position = index && entry && listPositionTypes(index).includes(entry.type ?? '')
      ? { id: entry.id, path: entry.path } : undefined;
    return this.change();
  }

  async setOptions(
    {
      isWide = this.isWide, showsAll = this.showsAll, hasFrames = this.hasFrames,
      arrangement = this.arrangement,
    }: {
      isWide?: boolean; showsAll?: boolean; hasFrames?: boolean; arrangement?: GraphArrangement;
    },
  ): Promise<GraphContent | undefined> {
    this.arrangement = arrangement;
    this.isWide = isWide;
    this.showsAll = showsAll;
    this.hasFrames = hasFrames;
    return this.change();
  }

  /** Only draws relations of one category, or all of them again. */
  async setCategory(category?: string): Promise<GraphContent | undefined> {
    const index = this.folder && await this.projects.current(this.folder);
    this.category = index && listCategoryFilters(index.config).find((name) => name === category);
    return this.change();
  }

  /** Hides the members of a group behind a single card, or shows them again. */
  async fold(path: string, isFolded: boolean): Promise<GraphContent | undefined> {
    if (isFolded) {
      this.folded.add(path);
    } else {
      this.folded.delete(path);
    }
    return this.change();
  }

  /** Lists the details of a card or line below the graph. */
  async select(selection: GraphSelection): Promise<GraphContent | undefined> {
    this.selection = selection;
    return this.refresh();
  }

  /** Opens an entry that the panel currently lists. */
  async openEntry(path: string): Promise<void> {
    const { folder, content } = this;
    const index = folder && await this.projects.current(folder);
    const entry = index?.entries.find((item) => item.path === path);
    const isShown = [...content?.cards ?? [], ...content?.frames ?? [], ...content?.broken ?? [],
      ...content?.details?.rows ?? []]
      .some((item) => item.path === path);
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
  async refresh(): Promise<GraphContent | undefined> {
    const generation = ++this.generation;
    if (!this.panel) {
      return undefined;
    }
    const project = await this.findProject();
    if (!this.panel || generation !== this.generation) {
      return undefined;
    }
    if (project && project.folder.uri.toString() !== this.folder?.uri.toString()) {
      // Choices belong to one project.
      [this.chosen, this.followed, this.position] = [undefined, undefined, undefined];
      [this.places, this.placeAt, this.isHeld] = [[], -1, false];
      this.folded.clear();
      this.mode = this.mode === 'entry' ? 'follow' : this.mode;
      this.folder = project.folder;
    }
    const content = this.describe(project);
    if (JSON.stringify(content) !== JSON.stringify(this.content)) {
      this.content = content;
      this.send();
    }
    return content;
  }

  private change(): Promise<GraphContent | undefined> {
    this.message = '';
    return this.refresh();
  }

  /** Uses the project of the open file, or else the one that is already shown. */
  private async findProject(): Promise<Project | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const own = this.document && vscode.workspace.getWorkspaceFolder(this.document.uri);
    const read = async (folder: vscode.WorkspaceFolder | undefined): Promise<Project[]> => {
      const index = folder && await this.projects.current(folder).catch(() => undefined);
      return folder && index ? [{ folder, index }] : [];
    };
    // A middle that was chosen or gone back to stays, also when the open file is in another project.
    const known = this.folder && folders.find(({ uri }) =>
      uri.toString() === this.folder!.uri.toString());
    const [first] = await read(this.mode === 'entry' || this.isHeld ? known : own);
    const [project] = first ? [first] : await read(known);
    if (project) {
      return project;
    }
    const all = (await Promise.all(folders.map(read))).flat();
    return all.length === 1 ? all[0] : undefined;
  }

  /** Finds a chosen entry. While its file has mistakes, the choice must survive. */
  private find(
    index: ProjectIndex, choice: Choice | undefined, types: readonly string[],
  ): IndexedEntry | 'unreadable' | undefined {
    const matches = (choice ? index.entriesById.get(choice.id) ?? [] : [])
      .filter(({ type }) => types.includes(type ?? ''));
    const isBroken = index.problems.some(({ path }) => path === choice?.path) &&
      !index.entries.some(({ path }) => path === choice?.path);
    return matches.find(({ path }) => path === choice?.path) ??
      (isBroken ? 'unreadable' : matches[0]);
  }

  /** What a place shows now, or undefined when its entry is gone or has mistakes. */
  private findPlace(
    index: ProjectIndex, { choice }: Place, types: readonly string[],
  ): IndexedEntry | 'project' | undefined {
    const entry = choice ? this.find(index, choice, types) : 'project';
    return entry === 'unreadable' ? undefined : entry;
  }

  /** The nearest place in one direction that shows something else than now. */
  private findStep(index: ProjectIndex, step: -1 | 1): number | undefined {
    const types = listCenterTypes(index);
    const current = this.places[this.placeAt];
    const shown = current && this.findPlace(index, current, types);
    for (let at = this.placeAt + step; this.places[at]; at += step) {
      const found = this.findPlace(index, this.places[at]!, types);
      if (found && found !== shown) {
        return at;
      }
    }
    return undefined;
  }

  /** Remembers a new middle. Like in a browser, it replaces those that were gone back from. */
  private remember(index: ProjectIndex, middle: IndexedEntry | undefined): void {
    const place: Place = {
      mode: this.mode, ...(middle ? { choice: { id: middle.id, path: middle.path } } : {}),
    };
    const current = this.places[this.placeAt];
    if (current && this.findPlace(index, current, listCenterTypes(index)) === (middle ?? 'project')) {
      this.places[this.placeAt] = place;
      return;
    }
    this.places = [...this.places.slice(0, this.placeAt + 1), place].slice(-MAX_PLACES);
    this.placeAt = this.places.length - 1;
  }

  private describe(project: Project | undefined): GraphContent {
    const { l10n } = vscode;
    const empty: GraphContent = {
      notice: '', summary: '', message: '', mode: this.mode, center: '', position: '',
      canGoBack: false, canGoForward: false, hasPositions: false, isWide: this.isWide,
      showsAll: this.showsAll, middle: '', current: '', canFrame: false, hasFrames: this.hasFrames,
      arrangement: this.arrangement, categories: [], category: '',
      cards: [], frames: [], lines: [], broken: [],
    };
    if (!project) {
      return { ...empty, notice: l10n.t('Open a file of a Worldbook project to see its relationships.') };
    }
    const { folder, index } = project;
    const centerTypes = listCenterTypes(index);
    if (!centerTypes.length) {
      return {
        ...empty,
        notice: l10n.t('The configuration has no type with the fields "from" and "to" for relationships.'),
      };
    }
    const path = this.document &&
      relative(folder.uri.fsPath, this.document.uri.fsPath).replaceAll('\\', '/');
    const own = index.entries.find((entry) => entry.path === path);
    if (own && !this.isHeld && centerTypes.includes(own.type ?? '')) {
      this.followed = { id: own.id, path: own.path };
    }

    const filters = listCategoryFilters(index.config);
    // A category that nothing uses any more would hide everything without a way back.
    this.category = filters.find((name) => name === this.category);
    const positionTypes = listPositionTypes(index);
    const place = this.find(index, this.position, positionTypes);
    if (this.position && !place) {
      this.position = undefined;
      this.message = l10n.t('The story position no longer exists, so all relationships are shown.');
    }
    let center = this.find(index, this.mode === 'follow' ? this.followed : this.chosen, centerTypes);
    if (this.mode === 'entry' && !center) {
      this.mode = 'follow';
      this.message = l10n.t('The chosen middle no longer exists. The graph follows the open file again.');
      center = this.find(index, this.followed, centerTypes);
    }
    const middle = this.mode === 'project' || typeof center !== 'object' ? undefined : center;
    if (middle || this.mode === 'project') {
      this.remember(index, middle);
    }
    const common: GraphContent = {
      ...empty, mode: this.mode, message: this.message, hasPositions: positionTypes.length > 0,
      categories: filters.map((name) => ({ name, label: describeCategory(name) })),
      category: this.category ?? '',
      canGoBack: this.findStep(index, -1) !== undefined,
      canGoForward: this.findStep(index, 1) !== undefined,
      position: typeof place === 'object' ? getEntryLabel(place) : '',
      center: this.mode !== 'project' && typeof center === 'object' ? getEntryLabel(center) : '',
    };
    if (place === 'unreadable' || this.mode !== 'project' && center === 'unreadable') {
      return { ...common, notice: l10n.t('Worldbook cannot read the middle or the story position now. The Problems panel shows why.') };
    }
    if (this.mode === 'follow' && !center) {
      return { ...common, notice: l10n.t('Open a character, chapter, country or another entry that characters are linked with, or choose the whole project.') };
    }

    const getTime = place && createTimeline(index, place);
    const graph = buildRelationGraph(index, {
      ...(middle ? { center: middle } : {}), ...(getTime ? { getTime } : {}),
      isWide: this.isWide, showsAll: this.showsAll, hasFrames: this.hasFrames, folded: this.folded,
      ...(this.category ? { category: this.category } : {}),
    });
    const { hub, hubFoldedCount, groups } = graph;
    const items = groups.flatMap((group) => group.characters);
    const characters = items.map(({ entry }) => entry);
    const frames = groups.flatMap((group) => group.frames);
    const lines = groups.flatMap((group) => group.lines);
    const isFrame = new Set(frames.map(({ entry }) => entry));
    const cards = [
      ...(hub && !isFrame.has(hub) ? [{ entry: hub, tags: [], foldedCount: hubFoldedCount }] : []),
      ...items,
    ];
    const shown = [...cards, ...frames].map(({ entry }) => entry);
    const byKey = new Map(lines.map((line) => [line.key, line]));
    const isEmpty = !shown.length;
    return {
      ...common,
      notice: isEmpty ? l10n.t('There are no relationships to show yet.') : '',
      summary: describeSummary(index, graph, characters, lines.length).join(' · '),
      middle: middle?.path ?? '',
      current: shown.some((entry) => entry.path === path) ? path! : '',
      canFrame: this.mode === 'project' && index.entries.some(({ type }) => type === GROUP_TYPE),
      cards: cards.map(({ entry, tags, foldedCount }) => {
        const words = [
          ...tags.map(getEntryLabel), ...(foldedCount ? [describeInner(foldedCount)] : [])];
        return {
          path: entry.path, label: getEntryLabel(entry),
          ...(entry === hub || !isCharacterType(index, entry.type)
            ? { type: getTypeLabel(entry, index) ?? '' } : {}),
          ...(words.length ? { tag: words.join(l10n.t(', ')) } : {}),
          ...(foldedCount === undefined ? {} : { isFolded: true as const }),
        };
      }),
      frames: frames.map(({ entry, omittedCount }) => ({
        path: entry.path, label: getEntryLabel(entry), type: getTypeLabel(entry, index) ?? '',
        note: omittedCount ? l10n.t('{0} more not drawn', omittedCount) : '',
      })),
      lines: lines.map((line) => ({
        key: line.key, text: describeLine(line), ends: line.ends.map((entry) => entry.path),
        style: (['solid', 'dashed'] as const)[getRank(line)] ?? 'faint',
        isInner: !line.relations.length, toFirst: line.toFirst, toSecond: line.toSecond,
      })),
      broken: graph.broken.map(({ entry, cause }) =>
        ({ path: entry.path, text: getEntryLabel(entry), note: describeCause(cause) })),
      ...(isEmpty ? {} : {
        layout: layOutGraph(groups, (key) => listLabels(byKey.get(key)!), hub?.path,
          this.mode === 'project' ? this.arrangement : 'rings'),
      }),
      ...this.describeSelection(index, shown, byKey, middle, getTime),
    };
  }

  private describeSelection(
    index: ProjectIndex, shown: readonly IndexedEntry[], lines: ReadonlyMap<string, GraphLine>,
    middle: IndexedEntry | undefined, getTime?: Timeline,
  ): Pick<GraphContent, 'details'> {
    const line = lines.get(this.selection.line ?? '');
    const entry = shown.find(({ path }) => path === this.selection.path);
    return line
      ? { details: describePair(index, line, getTime) }
      : entry
        ? { details: describeCharacter(index, entry, [...lines.values()],
          entry !== middle || this.mode === 'follow', this.category, getTime) }
        : {};
  }

  private async open(): Promise<GraphContent | undefined> {
    if (this.panel) {
      this.panel.reveal(undefined, true);
      return this.refresh();
    }
    const panel = vscode.window.createWebviewPanel(
      'worldbook.relationGraph', vscode.l10n.t('Relationship graph'),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] },
    );
    this.panel = panel;
    this.content = undefined;
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      this.receive(message).catch(() => vscode.window.showErrorMessage(
        vscode.l10n.t('Worldbook could not update the relationship graph.')));
    });
    panel.webview.html = renderGraphPage(randomBytes(16).toString('hex'));
    return this.refresh();
  }

  private send(): void {
    if (this.content) {
      void this.panel?.webview.postMessage(this.content);
    }
  }

  /** Lets the author search for the middle or the story position. */
  private async pick(kind: 'center' | 'position'): Promise<void> {
    const { folder } = this;
    const index = folder && await this.projects.current(folder);
    const entry = index && await pickEntry(folder.name, index, '',
      kind === 'center' ? listCenterTypes(index) : listPositionTypes(index));
    if (entry) {
      await (kind === 'center' ? this.setCenter(entry.path) : this.setPosition(entry.path));
    } else {
      // The page already shows the choice that the author cancelled.
      this.send();
    }
  }

  private async receive(message: unknown): Promise<void> {
    const { action, value } = (message ?? {}) as Record<string, unknown>;
    const text = typeof value === 'string' ? value : '';
    switch (action) {
      case 'ready':
        // The page starts empty again whenever its tab was hidden.
        this.send();
        break;
      case 'mode':
        await (text === 'entry' ? this.pick('center')
          : this.setMode(text === 'project' ? 'project' : 'follow'));
        break;
      case 'back':
        await this.go(-1);
        break;
      case 'forward':
        await this.go(1);
        break;
      case 'pickPosition':
        await this.pick('position');
        break;
      case 'clearPosition':
        await this.setPosition();
        break;
      case 'wide':
        await this.setOptions({ isWide: value === true });
        break;
      case 'all':
        await this.setOptions({ showsAll: value === true });
        break;
      case 'arrangement':
        await this.setOptions({ arrangement: text === 'force' ? 'force' : 'rings' });
        break;
      case 'category':
        await this.setCategory(text);
        break;
      case 'frames':
        await this.setOptions({ hasFrames: value === true });
        break;
      case 'fold':
      case 'unfold':
        await this.fold(text, action === 'fold');
        break;
      case 'card':
        await this.select({ path: text });
        break;
      case 'line':
        await this.select({ line: text });
        break;
      case 'center':
        await this.setCenter(text);
        break;
      case 'open':
        await this.openEntry(text);
        break;
    }
  }

  private refreshInBackground(): void {
    this.refresh().catch(() => {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Worldbook could not update the relationship graph.'));
    });
  }
}
