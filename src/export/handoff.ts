import { posix } from 'node:path';
import type { ContextResult } from '../context/build-context';
import { findMode } from '../context/task';
import { renderContext } from '../context/render-context';
import type { ContextTask } from '../context/task';
import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { hashBody } from '../core/summary-hash';

/** Shorter clauses are too common to prove that text was copied. */
const MIN_COPIED_LENGTH = 20;
const MIN_COPIED_CJK_LENGTH = 8;

export interface HandoffImage {
  /** Path relative to the project root. It stays in the project. */
  source: string;
  /** Neutral name in the exported folder, because file names can give secrets away. */
  target: string;
}

export interface Handoff {
  task: string;
  sources: string;
  images: HandoffImage[];
}

export interface Leak {
  kind: 'id' | 'text' | 'image' | 'name';
  /** Forbidden entry whose content would leave the project. */
  entry: IndexedEntry;
  /** The repeated words, as they stand in the forbidden entry. */
  clause?: string;
}

export function buildHandoff(
  index: ProjectIndex,
  task: ContextTask,
  result: ContextResult,
  images: readonly string[],
  replyFormat = '',
): Handoff {
  const { language } = index.config;
  const selected = images.map((source, position) => ({
    source,
    target: 'attachments/image-' + (position + 1) + posix.extname(source).toLowerCase(),
  }));
  const isChinese = /^zh/i.test(language);
  const list = selected.length
    ? (isChinese ? '\n# 附件\n\n' : '\n# Attachments\n\n') +
      selected.map(({ target }) => '- ' + target + '\n').join('')
    : '';
  const sources = {
    schema_version: 1,
    mode: findMode(task.mode, index.config).key,
    // Omitted entries, local paths and relations to other entries are left out on purpose.
    sources: result.items.map(({ entry, detail, reasons, notices, when }) => ({
      id: entry.id,
      name: entry.name,
      type: entry.type ?? null,
      status: entry.status ?? null,
      detail,
      version: hashBody(entry.body),
      reasons: [...new Set(reasons.map(({ kind }) => kind))],
      notices: notices.filter((notice) => notice !== 'mentions-forbidden'),
      ...(when ? { time: when.time ?? null, ...(when.isEnded ? { ended: true } : {}) } : {}),
    })),
    attachments: selected.map(({ target }) => target),
  };
  return {
    task: renderContext(result, task, language, replyFormat) + list,
    sources: JSON.stringify(sources, null, 2) + '\n',
    images: selected,
  };
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s*_`~>#|[\]()-]+/g, '');
}

function listClauses(entry: IndexedEntry): { clause: string; term: string }[] {
  return [entry.body, entry.summary ?? '', entry.summaryShort ?? '']
    .flatMap((text) => text.split(/[。！？!?；;，,：:\r\n]+/))
    .map((clause) => ({ clause: clause.trim(), term: normalize(clause) }))
    .filter(({ term }) => [...term].length >=
      (/\p{Script=Han}/u.test(term) ? MIN_COPIED_CJK_LENGTH : MIN_COPIED_LENGTH));
}

/**
 * Checks the finished output against every forbidden entry, whatever put the text there.
 * Reworded secrets cannot be recognized, so the author still has to read the preview.
 */
export function findLeaks(index: ProjectIndex, handoff: Handoff): Leak[] {
  const output = normalize(handoff.task + '\n' + handoff.sources);
  const leaks: Leak[] = [];
  for (const entry of index.entries) {
    if (entry.externalUse !== 'forbidden') {
      continue;
    }
    const has = (text: string) => {
      const term = normalize(text);
      return [...term].length > 1 && output.includes(term);
    };
    if (has(entry.id)) {
      leaks.push({ kind: 'id', entry });
    }
    const copied = listClauses(entry).find(({ term }) => output.includes(term));
    if (copied) {
      leaks.push({ kind: 'text', entry, clause: copied.clause });
    }
    const body = entry.body.normalize('NFKC');
    if (handoff.images.some(({ source }) => {
      const name = posix.basename(source).normalize('NFKC');
      return body.includes(name) || body.includes(encodeURIComponent(name));
    })) {
      leaks.push({ kind: 'image', entry });
    }
    if ([entry.name, ...entry.aliases, ...entry.formerNames,
      ...entry.searchNames.map(({ value }) => value)]
      .some((name) => name !== entry.id && has(name))) {
      leaks.push({ kind: 'name', entry });
    }
  }
  return leaks;
}
