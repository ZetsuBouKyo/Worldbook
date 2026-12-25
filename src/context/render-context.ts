import type { ContextItem, ContextResult } from './build-context';
import type { ContextTask, Section } from './task';

const TEXTS = {
  zh: {
    background: '# 背景資料',
    sections: { world: '世界與地點', time: '事件與時序', people: '人物與關係', other: '其他設定' },
    instruction: '# 本次指示', replyFormat: '# 回覆格式',
    free: '可自由發展', propose: '只能提案，不可當成定案', keep: '必須保留，不可改寫',
    draft: '（草稿，尚未定案）', summary: '（摘要）', ambiguous: '（同名條目，未確認所指）',
  },
  en: {
    background: '# Background',
    sections: {
      world: 'World and places', time: 'Events and time', people: 'Characters and relations',
      other: 'Other settings',
    },
    instruction: '# Instructions', replyFormat: '# Reply format',
    free: 'Develop freely', propose: 'Propose only, not settled', keep: 'Keep unchanged',
    draft: ' (draft, not settled)', summary: ' (summary)', ambiguous: ' (shared name, unconfirmed)',
  },
} satisfies Record<string, unknown> & Record<'zh' | 'en', {
  sections: Record<Section, string>; [key: string]: unknown;
}>;

/** Renders exactly what would be handed over. Omitted entries never appear in it. */
export function renderContext(
  result: ContextResult,
  task: ContextTask,
  language: string,
  replyFormat = '',
): string {
  const texts = /^zh/i.test(language) ? TEXTS.zh : TEXTS.en;
  const parts: string[] = [];
  let section: Section | undefined;
  const mark = ({ notices, detail }: ContextItem) =>
    (notices.includes('unsettled') ? texts.draft : '') +
    (detail === 'summary' ? texts.summary : '') +
    (notices.includes('ambiguous-name') ? texts.ambiguous : '');
  for (const item of result.items) {
    if (!section) {
      parts.push(texts.background);
    }
    if (section !== item.section) {
      section = item.section;
      parts.push('## ' + texts.sections[section]);
    }
    const [heading, ...rest] = item.text.split('\n');
    parts.push([heading + mark(item), ...rest].join('\n'));
  }
  const limits = (['free', 'propose', 'keep'] as const)
    .filter((key) => task.limits?.[key].trim())
    .map((key) => '- ' + texts[key] + (texts === TEXTS.zh ? '：' : ': ') + task.limits![key].trim());
  if (task.instruction.trim() || limits.length) {
    parts.push(texts.instruction, ...[task.instruction.trim(), limits.join('\n')].filter(Boolean));
  }
  // A format alone asks for nothing, so it only joins something to reply to.
  if (parts.length && replyFormat) {
    parts.push(texts.replyFormat, replyFormat);
  }
  return parts.length ? parts.join('\n\n') + '\n' : '';
}
