import { isMap, isSeq, parseDocument, stringify } from 'yaml';
import type { Document, YAMLSeq } from 'yaml';
import { readFrontMatter } from './entry';
import type { TextChange } from './summary-hash';

/** Always left out of the index, even when the configuration does not exclude it. */
export const PROPOSAL_DIRECTORY = 'notes/proposals';

export const ITEM_KINDS = ['new', 'change', 'assumption', 'impact'] as const;
export const DECISIONS = ['adopted', 'adapted', 'idea', 'rejected'] as const;
const PROPOSAL_STATUSES = ['pending', 'reviewed', 'rejected'] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];
export type Decision = (typeof DECISIONS)[number];
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** A passage of the reply that the author decides on separately. */
export interface ProposalItem {
  kind: ItemKind;
  /** Words of the reply, as they were when the author marked them. */
  text: string;
  /** Name of a suggested new entry. */
  name?: string;
  /** ID of the entry that would change, and its fingerprint from before the proposal. */
  target?: string;
  version?: string;
  decision?: Decision;
  /** Day of the decision. */
  decided?: string;
  /** Status of the target when the author decided. */
  target_status?: string;
  /** Draft that was created from a new entry. */
  entry?: string;
}

export interface Proposal {
  status: ProposalStatus;
  items: ProposalItem[];
  /** Fingerprints of the entries that were given as background, by ID. */
  sources: Record<string, string>;
}

export interface ProposalTask {
  mode: string;
  instruction: string;
  /** Entries that were given as background, by ID, with their fingerprints. */
  sources: Readonly<Record<string, string>>;
}

export function formatDay(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
}

/** Stores a reply word for word beside the task it answers. Nothing in it becomes settled. */
export function renderProposal(
  language: string,
  date: Date,
  reply: string,
  task: ProposalTask,
): string {
  const isChinese = /^zh/i.test(language);
  const instruction = task.instruction.trim().replace(/\r?\n/g, '\n> ');
  const ids = Object.keys(task.sources);
  const text = isChinese
    ? {
        title: '# 待審提案', task: '## 來源任務', mode: '模式：', sources: '背景：',
        reply: '## 回覆原文',
      }
    : {
        title: '# Proposal to review', task: '## Task', mode: 'Mode: ', sources: 'Background: ',
        reply: '## Original reply',
      };
  return [
    '---\nproposal_status: pending\ncreated: ' + formatDay(date) + '\n' +
      (ids.length ? stringify({ sources: task.sources }) : '') + '---',
    text.title,
    text.task,
    text.mode + task.mode,
    instruction && '> ' + instruction,
    ids.length ? text.sources + ids.join(', ') : '',
    text.reply,
    reply.trim(),
  ].filter(Boolean).join('\n\n') + '\n';
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.includes(value as T);
}

/** The first block only belongs to the proposal when it says so. A reply can start with one too. */
function readHeader(markdown: string): { doc: Document; source: string; offset: number } | undefined {
  const header = readFrontMatter(markdown);
  return header && /^proposal_status:/m.test(header.source)
    ? { doc: parseDocument(header.source), source: header.source, offset: header.offset }
    : undefined;
}

function readItem(value: unknown): ProposalItem | undefined {
  const item = value as Partial<Record<keyof ProposalItem, unknown>> | null;
  if (!item || !isOneOf(ITEM_KINDS, item.kind) || typeof item.text !== 'string') {
    return undefined;
  }
  const texts = (['name', 'target', 'version', 'decided', 'target_status', 'entry'] as const)
    .flatMap((key) => typeof item[key] === 'string' ? [[key, item[key]]] : []);
  return {
    kind: item.kind, text: item.text, ...Object.fromEntries(texts),
    ...(isOneOf(DECISIONS, item.decision) ? { decision: item.decision } : {}),
  };
}

/** Returns undefined when the front matter is damaged, so that nothing is lost by writing to it. */
export function readProposal(markdown: string): Proposal | undefined {
  const header = readHeader(markdown);
  if (!header) {
    return { status: 'pending', items: [], sources: {} };
  }
  if (header.doc.errors.length || !isMap(header.doc.contents)) {
    return undefined;
  }
  const data = header.doc.toJS() as Record<string, unknown>;
  const listed = data.items ?? [];
  const items = Array.isArray(listed) ? listed.map(readItem) : [undefined];
  if (items.includes(undefined)) {
    return undefined;
  }
  const sources = data.sources && typeof data.sources === 'object' ? data.sources : {};
  return {
    status: isOneOf(PROPOSAL_STATUSES, data.proposal_status) ? data.proposal_status : 'pending',
    items: items as ProposalItem[],
    sources: Object.fromEntries(Object.entries(sources)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  };
}

/** Changes only what differs, so that fields and comments of the author stay with each passage. */
function updateItems(doc: Document, listed: YAMLSeq, items: readonly ProposalItem[]): void {
  items.forEach((item, at) => {
    const node = listed.items[at];
    if (!isMap(node)) {
      listed.set(at, doc.createNode(item));
      return;
    }
    for (const [key, value] of Object.entries(item)) {
      if (node.get(key) !== value) {
        node.set(key, value);
      }
    }
  });
}

/** Records the review in the front matter. The reply below it is never touched. */
export function writeProposal(
  markdown: string,
  { status, items }: Pick<Proposal, 'status' | 'items'>,
): TextChange {
  const header = readHeader(markdown);
  const doc = header?.doc ?? parseDocument('proposal_status: pending\n');
  doc.set('proposal_status', status);
  const listed = doc.get('items');
  if (isSeq(listed)) {
    updateItems(doc, listed, items);
  } else if (items.length) {
    doc.set('items', doc.createNode(items));
  }
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n';
  const source = doc.toString({ lineWidth: 0 }).replace(/\r?\n/g, newline);
  return header
    ? { start: header.offset, end: header.offset + header.source.length, text: source }
    : { start: 0, end: 0, text: ['---', source + '---', '', ''].join(newline) };
}

/** Lists suggested new entries that an item mentions, but that the author has not adopted. */
export function findMissingEntries(items: readonly ProposalItem[], item: ProposalItem): string[] {
  return items.flatMap((other) =>
    other.kind === 'new' && other.name && other.name !== item.name && !other.entry &&
      item.text.includes(other.name) ? [other.name] : []);
}
