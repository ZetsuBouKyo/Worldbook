import { relative } from 'node:path';
import * as vscode from 'vscode';
import { chooseEntry, getSettings, SECTIONS, switchMode } from '../context/task';
import type {
  ContextSettings, ContextTask, EntryChoice, Section,
} from '../context/task';
import { CONTEXT_MODES } from '../core/project-config';
import { parseEntry } from '../core/entry-parser';
import { confirmSummary } from '../core/summary-hash';
import { listPositionTypes, POSITION_SIDES } from '../narrative/story-position';
import type { PositionSide } from '../narrative/story-position';
import {
  describeBlocker, getCustomPurpose, getModeLabel, getModePurpose, getSectionLabel, getSideLabel,
} from './context-labels';
import type { ContextSnapshot, ContextView, EntryNode } from './context-view';
import { getEntryLabel, getTypeLabel } from './entry-label';
import { pickEntry } from './entry-picker';
import type { LiveProjects } from './live-projects';


async function askNumber(
  prompt: string,
  value: number,
  minimum: number,
): Promise<number | undefined> {
  const text = await vscode.window.showInputBox({
    prompt,
    value: String(value),
    ignoreFocusOut: true,
    validateInput: (input) => /^\d{1,9}$/.test(input.trim()) && Number(input) >= minimum
      ? undefined
      : vscode.l10n.t('Enter a whole number of at least {0}.', minimum),
  });
  return text === undefined ? undefined : Number(text);
}

function askText(prompt: string, value: string): Thenable<string | undefined> {
  return vscode.window.showInputBox({ prompt, value, ignoreFocusOut: true });
}

const DEPTH_CHOICES = [0, 1, 2, 3];

function describeDepth(depth: number): string {
  const { l10n } = vscode;
  switch (depth) {
    case 0:
      return l10n.t('Only the starting entries');
    case 1:
      return l10n.t('Also their direct relations');
    default:
      return l10n.t('Also what those relations refer to');
  }
}

async function askDepth(title: string, current: number): Promise<number | undefined> {
  // The configuration can hold a larger number than the ones offered here.
  const depths = [...new Set([...DEPTH_CHOICES, current])];
  const choice = await vscode.window.showQuickPick(depths.map((depth) => ({
    label: String(depth), description: describeDepth(depth), depth,
    detail: depth === current ? vscode.l10n.t('In use') : undefined,
  })), { title });
  return choice?.depth;
}

async function changeSettings(
  { index, task }: ContextSnapshot,
): Promise<ContextTask | undefined> {
  const { l10n } = vscode;
  const settings = getSettings(task, index.config);
  const items = [
    {
      key: 'depth',
      label: l10n.t('Layers of relations to follow'),
      description: String(settings.depth),
    },
    {
      key: 'matchText',
      label: l10n.t('Add entries from the paragraph at the cursor'),
      description: settings.matchText ? l10n.t('On') : l10n.t('Off'),
      detail: l10n.t('Only affects the writing background. Hovers and links keep working.'),
    },
    {
      key: 'candidateLimit',
      label: l10n.t('Most entries to consider'),
      description: String(settings.candidateLimit),
    },
    {
      key: 'backgroundLimit',
      label: l10n.t('Most background tokens'),
      description: String(settings.backgroundLimit),
    },
    {
      key: 'capacity',
      label: l10n.t('Capacity of the receiving model'),
      description: task.capacity ? String(task.capacity.total) : l10n.t('Not set'),
    },
    { key: 'reset', label: l10n.t('Use the defaults of this mode'), description: '' },
  ];
  const choice = await vscode.window.showQuickPick(items);
  const override = (value: Partial<ContextSettings>) =>
    ({ ...task, overrides: { ...task.overrides, ...value } });
  switch (choice?.key) {
    case 'depth': {
      const depth = await askDepth(choice.label, settings.depth);
      return depth === undefined ? undefined : override({ depth });
    }
    case 'matchText':
      return override({ matchText: !settings.matchText });
    case 'candidateLimit':
    case 'backgroundLimit': {
      const value = await askNumber(choice.label, settings[choice.key], 1);
      return value === undefined ? undefined : override({ [choice.key]: value });
    }
    case 'capacity': {
      const total = await askNumber(
        l10n.t('Total tokens of the model, or 0 if unknown'), task.capacity?.total ?? 0, 0);
      if (!total) {
        return total === undefined ? undefined : { ...task, capacity: undefined };
      }
      const reserved = await askNumber(
        l10n.t('Tokens to keep free for the conversation, images, the reply and a margin'),
        task.capacity?.reserved ?? 0, 0);
      return reserved === undefined ? undefined : { ...task, capacity: { total, reserved } };
    }
    case 'reset':
      return { ...task, overrides: {}, capacity: undefined };
    default:
      return undefined;
  }
}

async function changeLimits(task: ContextTask): Promise<ContextTask | undefined> {
  const { l10n } = vscode;
  const free = await askText(l10n.t('What may be developed freely?'), task.limits?.free ?? '');
  if (free === undefined) {
    return undefined;
  }
  const propose = await askText(
    l10n.t('What may only be proposed?'), task.limits?.propose ?? '');
  if (propose === undefined) {
    return undefined;
  }
  const keep = await askText(l10n.t('What must stay unchanged?'), task.limits?.keep ?? '');
  return keep === undefined ? undefined : { ...task, limits: { free, propose, keep } };
}

async function changeOrder(task: ContextTask): Promise<ContextTask | undefined> {
  const order: Section[] = [];
  while (order.length < SECTIONS.length - 1) {
    const rest = task.sectionOrder.filter((section) => !order.includes(section));
    const choice = await vscode.window.showQuickPick(
      rest.map((section) => ({ label: getSectionLabel(section), section })),
      { title: vscode.l10n.t('Choose section {0} of the output', order.length + 1) });
    if (!choice) {
      return undefined;
    }
    order.push(choice.section);
  }
  const last = task.sectionOrder.filter((section) => !order.includes(section));
  return { ...task, sectionOrder: [...order, ...last] };
}

async function changeImages(
  { folder, task }: ContextSnapshot,
  supplied: unknown,
): Promise<ContextTask | undefined> {
  const { l10n, window } = vscode;
  if (task.attachments.length && !supplied) {
    const add = l10n.t('Add an image');
    const choice = await window.showQuickPick(
      [add, ...task.attachments], { title: l10n.t('Choose an image to remove it') });
    if (choice === undefined) {
      return undefined;
    }
    if (choice !== add) {
      return { ...task, attachments: task.attachments.filter((path) => path !== choice) };
    }
  }
  const file = supplied instanceof vscode.Uri ? supplied : (await window.showOpenDialog({
    defaultUri: folder.uri,
    filters: { [l10n.t('Images')]: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
  }))?.[0];
  if (!file) {
    return undefined;
  }
  const path = relative(folder.uri.fsPath, file.fsPath).replaceAll('\\', '/');
  if (path.startsWith('../') || /^[a-z]:/i.test(path)) {
    void window.showWarningMessage(l10n.t('Choose an image inside this project.'));
    return undefined;
  }
  return { ...task, attachments: [...new Set([...task.attachments, path])] };
}

/** Lets the author pick an entry, or clear the present one. Cancelling returns undefined. */
async function pickId(
  { folder, index }: ContextSnapshot,
  current: string | undefined,
  clearLabel: string,
  types?: readonly string[],
): Promise<{ id?: string } | undefined> {
  if (current !== undefined) {
    const change = vscode.l10n.t('Choose another entry');
    const choice = await vscode.window.showQuickPick([change, clearLabel]);
    if (choice !== change) {
      return choice === undefined ? undefined : {};
    }
  }
  const entry = await pickEntry(folder.name, index, '', types);
  return entry && { id: entry.id };
}

/** Asks for an event or chapter, and whether the text takes place before, during or after it. */
async function changePosition(
  { folder, index, task }: ContextSnapshot,
): Promise<ContextTask | undefined> {
  const { l10n, window } = vscode;
  const types = listPositionTypes(index);
  const hasSide = (id: string) =>
    types.includes(index.entriesById.get(id)?.[0]?.type ?? '');
  const change = l10n.t('Choose another entry');
  const sides = l10n.t('Before, during or after');
  const clear = l10n.t('Clear the story position');
  let id = task.position;
  if (id !== undefined) {
    const choice = await window.showQuickPick([change, ...(hasSide(id) ? [sides] : []), clear]);
    if (choice === undefined) {
      return undefined;
    }
    if (choice === clear) {
      return { ...task, position: undefined, positionSide: undefined };
    }
    id = choice === sides ? id : undefined;
  }
  // Without any story order, the position only adds the entry to the background.
  id ??= (await pickEntry(folder.name, index, '', types.length ? types : undefined))?.id;
  if (id === undefined || !hasSide(id)) {
    return id === undefined ? undefined : { ...task, position: id, positionSide: undefined };
  }
  const details: Record<PositionSide, string> = {
    before: l10n.t('It has not happened yet, for example in a prequel'),
    at: l10n.t('It is happening'),
    after: l10n.t('It is over'),
  };
  const side = await window.showQuickPick(
    // The usual choice comes first, so that Enter accepts it.
    [...POSITION_SIDES].sort((a, b) => Number(b === 'at') - Number(a === 'at'))
      .map((value) => ({ label: getSideLabel(value), detail: details[value], value })),
    { title: l10n.t('When does the text take place?') });
  return side && { ...task, position: id, positionSide: side.value };
}

/** Offers only the entries that are forbidden now. Nothing is chosen automatically. */
async function pickForbidden({ index }: ContextSnapshot): Promise<string | undefined> {
  const { l10n, window } = vscode;
  const items = index.entries.filter(({ externalUse }) => externalUse === 'forbidden')
    .map((entry) => ({
      label: getEntryLabel(entry), description: getTypeLabel(entry, index),
      detail: entry.path, id: entry.id,
    }));
  if (!items.length) {
    void window.showInformationMessage(l10n.t('No other entry is forbidden to leave the project.'));
    return undefined;
  }
  return (await window.showQuickPick(items, {
    title: l10n.t('Choose an entry to allow for one handoff'), matchOnDetail: true,
  }))?.id;
}

export function registerContextCommands(
  context: vscode.ExtensionContext,
  view: ContextView,
  projects: LiveProjects,
): void {
  const { commands, window, workspace, l10n } = vscode;

  async function getSnapshot(): Promise<ContextSnapshot | undefined> {
    // A file that was opened just now has its own task.
    view.settle();
    const snapshot = await view.getSnapshot();
    if (!snapshot) {
      void window.showWarningMessage(
        l10n.t('Open a Markdown file of a Worldbook project first.'));
    }
    return snapshot;
  }

  function register(
    name: string,
    change: (snapshot: ContextSnapshot, supplied?: unknown) =>
      Thenable<ContextTask | undefined> | ContextTask | undefined,
  ): void {
    context.subscriptions.push(
      commands.registerCommand('worldbook.' + name, async (supplied?: unknown) => {
        const snapshot = await getSnapshot();
        const task = snapshot && await change(snapshot, supplied);
        if (task) {
          await view.setTask(snapshot.folder, task, snapshot.slot);
        }
      }));
  }

  register('contextMode', async ({ index, task }) => {
    const choice = await window.showQuickPick(
      [
        ...CONTEXT_MODES.map((mode) => ({ mode, detail: getModePurpose(mode) })),
        ...index.config.contextModes.map((custom) =>
          ({ mode: custom.key, detail: getCustomPurpose(custom, index.config) })),
      ].map(({ mode, detail }) => {
        const { depth, candidateLimit, backgroundLimit } =
          getSettings(switchMode(task, mode), index.config);
        return {
          mode,
          label: getModeLabel(mode, index.config),
          description: l10n.t(
            '{0} layers, {1} entries, {2} tokens', depth, candidateLimit, backgroundLimit),
          detail,
        };
      }),
      { title: l10n.t('Changing the mode resets range and budget, and keeps your choices.') });
    return choice && switchMode(task, choice.mode);
  });
  register('contextPosition', changePosition);
  register('contextViewpoint', async (snapshot) => {
    const { task } = snapshot;
    const choice = await pickId(
      snapshot, task.viewpoint, l10n.t('Use the viewpoint of the author'), ['character']);
    return choice && { ...task, viewpoint: choice.id };
  });
  register('contextInstruction', async ({ task }) => {
    const instruction = await askText(
      l10n.t('What should be written? Your words are passed on unchanged.'), task.instruction);
    return instruction === undefined ? undefined : { ...task, instruction };
  });
  register('contextLimits', ({ task }) => changeLimits(task));
  register('contextSettings', changeSettings);
  register('contextOrder', ({ task }) => changeOrder(task));
  register('contextImages', changeImages);

  const idOf = (node: unknown) => (node as EntryNode | undefined)?.item?.entry.id;
  const choices: [string, EntryChoice | undefined][] = [
    ['contextPin', 'pinned'], ['contextUnpin', undefined],
    ['contextRequire', 'required'],
    ['contextExclude', 'excluded'], ['contextClearChoice', undefined],
  ];
  for (const [name, choice] of choices) {
    register(name, ({ task }, node) => {
      const id = idOf(node);
      return id === undefined ? undefined : chooseEntry(task, id, choice);
    });
  }
  register('contextSummarize', ({ task }, node) => {
    const id = idOf(node);
    if (id === undefined) {
      return undefined;
    }
    const rest = task.summarized.filter((item) => item !== id);
    return {
      ...task, summarized: rest.length === task.summarized.length ? [...rest, id] : rest,
    };
  });

  context.subscriptions.push(
    commands.registerCommand('worldbook.contextAllowOnce', async (node?: unknown) => {
      const snapshot = await getSnapshot();
      const id = snapshot && (idOf(node) ?? await pickForbidden(snapshot));
      if (!snapshot || id === undefined) {
        return;
      }
      if (snapshot.index.entriesById.get(id)?.length !== 1) {
        void window.showWarningMessage(
          l10n.t('The ID "{0}" is used by more than one entry.', id));
        return;
      }
      view.setAllowed(snapshot.folder, id, true, snapshot.allowanceKey);
    }),
    commands.registerCommand('worldbook.contextDisallow', (node?: EntryNode) => {
      const id = idOf(node);
      if (node && id !== undefined) {
        view.setAllowed(node.folder, id, false);
      }
    }),
    commands.registerCommand('worldbook.contextFix', () => view.toggleFixed()),
    commands.registerCommand('worldbook.contextFollow', () => view.followActive()),
    commands.registerCommand('worldbook.visitContextEntry', (uri?: unknown) =>
      uri instanceof vscode.Uri ? view.visit(uri) : undefined),
    commands.registerCommand('worldbook.previewContext', async () => {
      const snapshot = await getSnapshot();
      if (!snapshot) {
        return;
      }
      await view.showPreview(snapshot.folder);
      const [blocker] = snapshot.result.blockers;
      if (blocker) {
        void window.showWarningMessage(describeBlocker(blocker));
      }
    }),
    commands.registerCommand('worldbook.confirmSummary', async () => {
      const document = window.activeTextEditor?.document;
      const folder = document && workspace.getWorkspaceFolder(document.uri);
      const index = folder && await projects.current(folder).catch(() => undefined);
      const text = document?.getText() ?? '';
      const entry = index && parseEntry(text, index.config).entry;
      const change = entry && (entry.summary || entry.summaryShort) && confirmSummary(text);
      if (!document || !change) {
        void window.showWarningMessage(
          l10n.t('Open an entry with a summary or summary_short field first.'));
        return;
      }
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(
        document.positionAt(change.start), document.positionAt(change.end)), change.text);
      await workspace.applyEdit(edit);
    }),
  );
}
