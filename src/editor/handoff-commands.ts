import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import * as vscode from 'vscode';
import { buildHandoff, findLeaks } from '../export/handoff';
import type { Handoff, Leak } from '../export/handoff';
import { isAhead } from '../narrative/story-position';
import { describeBlocker, describeNotice, describeTime } from './context-labels';
import type { ContextSnapshot, ContextView } from './context-view';
import { getEntryLabel } from './entry-label';
import { inspect } from './project-files';
import { getTimestamp } from './timestamp';

/** Questions that only the author can answer. Host tests replace them. */
export interface HandoffPrompts {
  confirm(message: string, detail: string, action: string): Promise<boolean>;
  chooseFolder(): Promise<string | undefined>;
  /** Resolves to undefined when the author cancels the whole export. */
  includeImage(path: string): Promise<boolean | undefined>;
}

const dialogs: HandoffPrompts = {
  async confirm(message, detail, action) {
    return await vscode.window.showWarningMessage(
      message, { modal: true, detail }, action) === action;
  },
  async chooseFolder() {
    const folders = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      openLabel: vscode.l10n.t('Export here'),
    });
    return folders?.[0]?.fsPath;
  },
  async includeImage(path) {
    const { l10n } = vscode;
    const include = l10n.t('Include this image');
    const skip = l10n.t('Leave it out');
    const choice = await vscode.window.showWarningMessage(
      l10n.t('Hand over the image {0}?', path),
      {
        modal: true,
        detail: l10n.t(
          'It is copied unchanged under a neutral name. Data inside the file is not checked.'),
      },
      include, skip);
    return choice === undefined ? undefined : choice === include;
  },
};

function describeLeak({ kind, entry, clause = '' }: Leak): string {
  const { l10n } = vscode;
  const label = getEntryLabel(entry);
  return {
    id: l10n.t('The output contains the ID of {0}.', label),
    text: l10n.t('The output repeats a sentence of {0}: "{1}"', label, clause),
    image: l10n.t('An image belongs to {0}.', label),
    name: l10n.t('The output mentions the name {0}.', label),
  }[kind];
}

function describeSources({ result }: ContextSnapshot): string {
  const beliefs = result.beliefs.map(({ entry, belief, notices }) =>
    '• ' + vscode.l10n.t('Only what the character believes about {0}: {1}',
      getEntryLabel(entry), belief.replace(/^- /, '')) +
    (notices.length ? ' (' + notices.map(describeNotice).join(', ') + ')' : ''));
  return [...result.items.map((item) => {
    const { when } = item;
    const notices = [
      ...(when && (when.isEnded || isAhead(when.time) || when.time === 'undecided')
        ? [describeTime(when)]
        : []),
      ...item.notices.map(describeNotice),
    ].join(', ');
    return '• ' + getEntryLabel(item.entry) + (notices ? ' (' + notices + ')' : '');
  }), ...beliefs].join('\n');
}

async function isInside(root: string, folder: string): Promise<boolean> {
  const path = relative(await realpath(root), await realpath(folder));
  return !path || !isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path);
}

/** Copies or exports the background after the author has seen and confirmed it. */
export class HandoffService {
  constructor(private readonly view: ContextView) {}

  async copy(prompts = dialogs): Promise<boolean> {
    const { env, l10n, window } = vscode;
    this.view.settle();
    const checked = await this.prepare(prompts, [], l10n.t('Copy'));
    if (!checked) {
      return false;
    }
    await env.clipboard.writeText(checked.handoff.task);
    this.view.finishHandoff(checked.snapshot);
    void window.showInformationMessage(l10n.t('Copied the background. Images are not included.'));
    return true;
  }

  /** Returns the new folder, or undefined when nothing was written. */
  async export(prompts = dialogs): Promise<string | undefined> {
    const { l10n, window, workspace } = vscode;
    this.view.settle();
    const snapshot = await this.view.getSnapshot();
    const images: string[] = [];
    for (const path of snapshot?.task.attachments ?? []) {
      const isIncluded = await prompts.includeImage(path);
      if (isIncluded === undefined) {
        return undefined;
      }
      if (isIncluded) {
        images.push(path);
      }
    }
    const checked = await this.prepare(prompts, images, l10n.t('Choose a folder'));
    const parent = checked && await prompts.chooseFolder();
    if (!checked || !parent) {
      return undefined;
    }
    for (const { uri } of workspace.workspaceFolders ?? []) {
      if (uri.scheme === 'file' && await isInside(uri.fsPath, parent)) {
        void window.showErrorMessage(l10n.t(
          'Choose a folder outside the project, so that exports are not indexed or committed.'));
        return undefined;
      }
    }
    try {
      const target = await this.write(
        checked.snapshot.folder.uri.fsPath, parent, checked.handoff);
      this.view.finishHandoff(checked.snapshot);
      void window.showInformationMessage(l10n.t('Exported the background to {0}', target));
      return target;
    } catch {
      void window.showErrorMessage(
        l10n.t('The export is incomplete. Check the images and the folder, then try again.'));
      return undefined;
    }
  }

  private async prepare(
    prompts: HandoffPrompts,
    images: readonly string[],
    action: string,
  ): Promise<{ snapshot: ContextSnapshot; handoff: Handoff } | undefined> {
    const { l10n, window } = vscode;
    const read = async () => {
      const snapshot = await this.view.getSnapshot();
      return snapshot && {
        snapshot,
        handoff: buildHandoff(
          snapshot.index, snapshot.task, snapshot.result, images, snapshot.replyFormat),
      };
    };
    const current = await read();
    if (!current) {
      void window.showWarningMessage(
        l10n.t('Open a Markdown file of a Worldbook project first.'));
      return undefined;
    }
    const { snapshot, handoff } = current;
    const leaks = findLeaks(snapshot.index, handoff);
    const stops = [
      ...snapshot.result.blockers.map(describeBlocker),
      ...leaks.filter(({ kind }) => kind !== 'name').map(describeLeak),
    ];
    if (stops.length) {
      void window.showErrorMessage(l10n.t('Nothing was handed over. {0}', stops.join(' ')));
      return undefined;
    }
    if (!handoff.task.trim()) {
      void window.showWarningMessage(l10n.t('There is no background to hand over yet.'));
      return undefined;
    }
    await this.view.showPreview(snapshot.folder);
    const names = leaks.map(describeLeak).join('\n');
    const { allowed } = snapshot;
    const detail = [
      allowed.length ? l10n.t('Normally these entries must not leave the project:') + '\n' +
        allowed.map((entry) => '• ' + getEntryLabel(entry)).join('\n') : '',
      names && l10n.t('Check these names of entries that must not leave the project:') +
        '\n' + names,
      l10n.t('Sources:') + '\n' + describeSources(snapshot),
      handoff.images.length ? l10n.t('Images: {0}', handoff.images.length) : '',
    ].filter(Boolean).join('\n\n');
    if (!await prompts.confirm(
      l10n.t('Hand over exactly the text shown in the preview?'), detail, allowed.length
        ? l10n.t('Hand over {0} forbidden entries anyway', allowed.length)
        : action)) {
      return undefined;
    }
    // Files can change while the author reads, and only the confirmed text may leave.
    const latest = await read();
    if (latest?.handoff.task !== handoff.task || latest.handoff.sources !== handoff.sources ||
        latest.snapshot.allowed.map(({ id }) => id).join() !== allowed.map(({ id }) => id).join()) {
      void window.showWarningMessage(
        l10n.t('The background changed after you confirmed it. Review it again.'));
      return undefined;
    }
    return { snapshot, handoff };
  }

  private async write(root: string, parent: string, handoff: Handoff): Promise<string> {
    // Read every image first, so that a missing one does not leave a partial export.
    const images = await Promise.all(handoff.images.map(async ({ source, target }) => {
      const parts = source.split('/');
      for (let depth = 1; depth <= parts.length; depth++) {
        if (!await inspect(join(root, ...parts.slice(0, depth)), depth < parts.length)) {
          throw new Error('Missing image');
        }
      }
      return { target, content: await readFile(join(root, source)) };
    }));
    const folder = join(parent, 'worldbook-' + getTimestamp(new Date()));
    await mkdir(folder);
    await writeFile(join(folder, 'task.md'), handoff.task, { flag: 'wx' });
    await writeFile(join(folder, 'sources.json'), handoff.sources, { flag: 'wx' });
    if (images.length) {
      await mkdir(join(folder, 'attachments'));
    }
    for (const { target, content } of images) {
      await writeFile(join(folder, target), content, { flag: 'wx' });
    }
    return folder;
  }
}

export function registerHandoffCommands(
  context: vscode.ExtensionContext,
  service: HandoffService,
): void {
  // Arguments are ignored, so that no other extension can skip the confirmation.
  context.subscriptions.push(
    vscode.commands.registerCommand('worldbook.copyContext', () => service.copy()),
    vscode.commands.registerCommand('worldbook.exportContext', () => service.export()),
  );
}
