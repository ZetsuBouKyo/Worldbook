import * as vscode from 'vscode';
import {
  DECISIONS, findMissingEntries, formatDay, ITEM_KINDS, readProposal,
} from '../core/proposal';
import type { Decision, ItemKind, ProposalItem, ProposalStatus } from '../core/proposal';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { hashEntry } from '../core/summary-hash';
import { findImpact } from '../narrative/impact';
import { createEntry } from './entry-files';
import { getEntryLabel } from './entry-label';
import { pickEntry } from './entry-picker';
import type { ImpactView } from './impact-view';
import type { LiveProjects } from './live-projects';
import { withFolder } from './project-commands';
import { isProposal, updateProposal } from './proposal-files';
import {
  getDecisionLabel, getKindLabel, getProposalStatusLabel,
} from './proposal-view';
import type { ProposalFileNode, ProposalItemNode, ProposalView } from './proposal-view';

type WarningAnswer = 'continue' | 'impact' | undefined;
type MissingDraftAnswer = 'create' | 'record' | undefined;

/** Questions that only the author can answer. Host tests replace them. */
export interface ReviewPrompts {
  warn(message: string, detail: string, canShowImpact: boolean): Promise<WarningAnswer>;
  /** The draft of an earlier adoption is gone, or stored where the index does not look. */
  replaceDraft(id: string): Promise<MissingDraftAnswer>;
  chooseType(index: ProjectIndex): Promise<string | undefined>;
  chooseName(suggested: string): Promise<string | undefined>;
}

const dialogs: ReviewPrompts = {
  async warn(message, detail, canShowImpact) {
    const { l10n, window } = vscode;
    const proceed = l10n.t('Continue');
    const impact = l10n.t('Show what it affects');
    const choice = await window.showWarningMessage(message, { modal: true, detail },
      ...(canShowImpact ? [proceed, impact] : [proceed]));
    return choice === proceed ? 'continue' : choice === impact ? 'impact' : undefined;
  },
  async replaceDraft(id) {
    const { l10n, window } = vscode;
    const create = l10n.t('Create a new draft');
    const record = l10n.t('Only record the decision');
    const choice = await window.showWarningMessage(
      l10n.t('The draft "{0}" of this passage was not found.', id), {
        modal: true,
        detail: l10n.t('It may be deleted, archived or have invalid fields. ' +
          'A new draft gets a new ID, and an existing file stays as it is.'),
      }, create, record);
    return choice === create ? 'create' : choice === record ? 'record' : undefined;
  },
  async chooseType({ config }) {
    return (await vscode.window.showQuickPick(
      config.types.map(({ key, label, directory }) => ({ key, label, detail: directory })),
      { title: vscode.l10n.t('Choose an entry type'), ignoreFocusOut: true }))?.key;
  },
  async chooseName(suggested) {
    return vscode.window.showInputBox({
      prompt: vscode.l10n.t('Enter a name or leave blank for an unnamed draft.'),
      value: suggested, ignoreFocusOut: true,
    });
  },
};

export interface MarkRequest {
  kind: ItemKind;
  name?: string;
  target?: string;
}

/** Records decisions one passage at a time. It creates drafts, but never edits an entry. */
export class ProposalReview {
  constructor(
    private readonly projects: LiveProjects,
    private readonly view: ProposalView,
    private readonly impact: ImpactView,
  ) {}

  /** Marks the selected passage of an open proposal. */
  async mark(supplied?: MarkRequest): Promise<boolean> {
    const { l10n, window, workspace } = vscode;
    const editor = window.activeTextEditor;
    const folder = editor && workspace.getWorkspaceFolder(editor.document.uri);
    const text = editor?.document.getText(editor.selection).replace(/\r\n/g, '\n').trim();
    if (!editor || !folder || !text || !isProposal(folder, editor.document.uri)) {
      void window.showWarningMessage(
        l10n.t('Open a saved proposal and select the passage to review first.'));
      return false;
    }
    const { uri } = editor.document;
    const index = await this.projects.current(folder).catch(() => undefined);
    const request = index && (supplied ?? await this.askKind(folder, index));
    if (!index || !request) {
      return false;
    }
    const target = request.target === undefined
      ? undefined
      : index.entriesById.get(request.target)?.[0];
    const sources = readProposal(editor.document.getText())?.sources ?? {};
    const item: ProposalItem = {
      kind: request.kind, text,
      ...(request.name?.trim() ? { name: request.name.trim() } : {}),
      // The version from before the reply shows whether the entry has changed since.
      ...(target ? { target: target.id, version: sources[target.id] ?? hashEntry(target) } : {}),
    };
    return this.save(uri, ({ items }) => ({ status: 'pending', items: [...items, item] }));
  }

  async decide(
    { file, item, position }: ProposalItemNode,
    decision: Decision,
    prompts = dialogs,
  ): Promise<boolean> {
    const { l10n, window } = vscode;
    const { folder, uri } = file;
    const index = await this.projects.current(folder).catch(() => undefined);
    const proposal = file.proposal;
    if (!index || !proposal) {
      return false;
    }
    const isAdopting = decision === 'adopted' || decision === 'adapted';
    const targets = item.kind === 'change' && item.target !== undefined
      ? index.entriesById.get(item.target) ?? []
      : [];
    const [target] = targets;
    if (isAdopting && item.kind === 'change' && targets.length !== 1) {
      void window.showWarningMessage(l10n.t(
        'The entry to change was not found, or its ID is used more than once. Check it first.'));
      return false;
    }
    if (isAdopting) {
      const warnings = this.listWarnings(index, item, proposal.items, target);
      const answer = warnings.length
        ? await prompts.warn(l10n.t('Check this before you adopt the passage.'),
            warnings.join('\n\n'), target !== undefined)
        : 'continue';
      if (answer === 'impact' && target) {
        await this.impact.show({ folder, index, entry: target });
      }
      if (answer !== 'continue') {
        return false;
      }
    }
    const change: Partial<ProposalItem> = {
      decision, decided: formatDay(new Date()),
      ...(target?.status ? { target_status: target.status } : {}),
    };
    let needsDraft = isAdopting && item.kind === 'new';
    if (needsDraft && item.entry) {
      const answer = index.entriesById.has(item.entry)
        ? 'record'
        : await prompts.replaceDraft(item.entry);
      if (!answer) {
        return false;
      }
      needsDraft = answer === 'create';
    }
    if (needsDraft) {
      const entry = await this.createDraft(folder, index, item, prompts);
      if (!entry) {
        return false;
      }
      change.entry = entry;
    }
    const isSaved = await this.save(uri, ({ status, items }) =>
      // The file may have changed in the meantime, and only the same passage may be updated.
      items[position]?.text === item.text && items[position].kind === item.kind
        ? { status, items: items.map((other, at) => at === position ? { ...other, ...change } : other) }
        : undefined);
    if (isSaved && isAdopting) {
      await this.openResult(folder, uri, index, target, change.entry ?? item.entry);
    }
    return isSaved;
  }

  /** Closes or reopens a whole proposal. Passages keep their own decisions. */
  async finish({ file }: ProposalFileNode, status: ProposalStatus): Promise<boolean> {
    return this.save(file.uri, ({ items }) => ({ status, items }));
  }

  private async askKind(
    folder: vscode.WorkspaceFolder,
    index: ProjectIndex,
  ): Promise<MarkRequest | undefined> {
    const { l10n, window } = vscode;
    const kind = (await window.showQuickPick(
      ITEM_KINDS.map((value) => ({ label: getKindLabel(value), value })),
      { title: l10n.t('What does this passage suggest?') }))?.value;
    if (kind === 'new') {
      const name = await window.showInputBox({
        prompt: l10n.t('Name of the new entry, or leave it blank.'), ignoreFocusOut: true,
      });
      return name === undefined ? undefined : { kind, name };
    }
    if (kind === 'change') {
      const target = await pickEntry(folder.name, index, '');
      return target && { kind, target: target.id };
    }
    return kind && { kind };
  }

  private listWarnings(
    index: ProjectIndex,
    item: ProposalItem,
    items: readonly ProposalItem[],
    target: IndexedEntry | undefined,
  ): string[] {
    const { l10n } = vscode;
    const missing = findMissingEntries(items, item);
    const direct = target ? findImpact(index, target, 1)[0]?.length ?? 0 : 0;
    return [
      target?.status === 'spec' && l10n.t(
        '"{0}" is settled, and {1} entries refer to it directly. It stays settled unless you ' +
        'change its status.', getEntryLabel(target), direct),
      target && item.version && item.version !== hashEntry(target) &&
        l10n.t('"{0}" has changed since this proposal was made.', getEntryLabel(target)),
      missing.length && l10n.t(
        'The passage mentions new entries that you have not adopted: {0}', missing.join(', ')),
    ].filter((text) => typeof text === 'string');
  }

  private async createDraft(
    folder: vscode.WorkspaceFolder,
    index: ProjectIndex,
    item: ProposalItem,
    prompts: ReviewPrompts,
  ): Promise<string | undefined> {
    const type = await prompts.chooseType(index);
    const name = type && await prompts.chooseName(item.name ?? '');
    if (!type || name === undefined) {
      return undefined;
    }
    const entry = await withFolder(() => createEntry(
      folder.uri.fsPath, index.config, type, name, undefined, item.text), folder);
    if (entry) {
      this.projects.schedule(vscode.Uri.file(entry.path));
    }
    return entry?.id;
  }

  private async openResult(
    folder: vscode.WorkspaceFolder,
    proposal: vscode.Uri,
    index: ProjectIndex,
    target: IndexedEntry | undefined,
    created: string | undefined,
  ): Promise<void> {
    const { ViewColumn, window } = vscode;
    const current = await this.projects.current(folder).catch(() => undefined) ?? index;
    const entry = target ?? (created ? current.entriesById.get(created)?.[0] : undefined);
    if (entry) {
      await window.showTextDocument(proposal, { viewColumn: ViewColumn.One, preview: false });
      await window.showTextDocument(vscode.Uri.joinPath(folder.uri, entry.path),
        { viewColumn: ViewColumn.Two, preview: false });
    }
  }

  private async save(
    uri: vscode.Uri,
    change: Parameters<typeof updateProposal>[1],
  ): Promise<boolean> {
    const isSaved = await updateProposal(uri, change).catch(() => false);
    if (!isSaved) {
      void vscode.window.showErrorMessage(vscode.l10n.t(
        'The review was not recorded. Check {0}.', vscode.workspace.asRelativePath(uri)));
    }
    this.view.refresh();
    return isSaved;
  }

  /** Moves a proposal to the recycle bin, where the author can still get it back. */
  async remove(
    { file: { uri, name } }: ProposalFileNode, confirm = confirmRemoval, useTrash = true,
  ): Promise<boolean> {
    if (!await confirm(name)) {
      return false;
    }
    const { l10n, window, workspace, TabInputText } = vscode;
    const tabs = window.tabGroups.all.flatMap((group) => group.tabs).filter(({ input }) =>
      input instanceof TabInputText && input.uri.toString() === uri.toString());
    // VS Code asks about unsaved changes, and the author can still stop here.
    if (tabs.length && !await window.tabGroups.close(tabs)) {
      return false;
    }
    const isRemoved = await workspace.fs.delete(uri, { useTrash }).then(() => true, () => false);
    if (!isRemoved) {
      void window.showErrorMessage(
        l10n.t('{0} could not be moved to the recycle bin.', workspace.asRelativePath(uri)));
    }
    this.view.refresh();
    return isRemoved;
  }
}

/** The button sits next to others, so a wrong click must not remove anything. */
async function confirmRemoval(name: string): Promise<boolean> {
  const { l10n, window } = vscode;
  const remove = l10n.t('Move to recycle bin');
  return await window.showWarningMessage(l10n.t('Delete the proposal {0}?', name), {
    modal: true,
    detail: l10n.t('Entries that already use it stay as they are.'),
  }, remove) === remove;
}

export function registerProposalReview(
  context: vscode.ExtensionContext,
  review: ProposalReview,
): void {
  const { commands, l10n, window } = vscode;
  context.subscriptions.push(
    commands.registerCommand('worldbook.markProposalItem', () => review.mark()),
    commands.registerCommand('worldbook.decideProposalItem', async (node?: ProposalItemNode) => {
      const choice = node?.kind === 'item' && await window.showQuickPick(
        DECISIONS.map((decision) => ({ label: getDecisionLabel(decision), decision })),
        { title: l10n.t('What do you decide about this passage?') });
      return node && choice ? review.decide(node, choice.decision) : false;
    }),
    commands.registerCommand('worldbook.finishProposal', async (node?: ProposalFileNode) => {
      const statuses = ['reviewed', 'rejected', 'pending'] as const;
      const choice = node?.kind === 'file' && await window.showQuickPick(
        statuses.map((status) => ({ label: getProposalStatusLabel(status), status })),
        { title: l10n.t('State of the whole proposal') });
      return node && choice ? review.finish(node, choice.status) : false;
    }),
    commands.registerCommand('worldbook.deleteProposal', (node?: ProposalFileNode) =>
      node?.kind === 'file' ? review.remove(node) : false),
  );
}
