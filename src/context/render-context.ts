import type { ContextItem, ContextResult } from './build-context';
import { isAhead } from '../narrative/story-position';
import type { ContextTask, Section } from './task';

const TEXTS = {
  zh: {
    background: '# 背景資料',
    sections: { world: '世界與地點', time: '事件與時序', people: '人物與關係', other: '其他設定' },
    instruction: '# 本次指示', replyFormat: '# 回覆格式',
    free: '可自由發展', propose: '只能提案，不可當成定案', keep: '必須保留，不可改寫',
    draft: '（草稿，尚未定案）', summary: '（摘要）', ambiguous: '（同名條目，未確認所指）',
    undecided: '（先後未定）', ended: '（已結束）',
    unrecorded: '（沒有記錄視角角色知情）', unclear: '（無法判定視角角色是否知情）',
    knowledge: '## 角色的認知',
    future: '# 已定的未來',
    futureRule: '以下的事還沒發生。內容不可與它們矛盾，也不可讓角色得知或在文中透露。',
    possible: '# 可能的未來',
    possibleRule: '以下的事只在故事的其中一條線發生，不可當成已定，也不可讓角色得知或在文中透露。',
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
    undecided: ' (order not decided)', ended: ' (ended)',
    unrecorded: ' (no record that the viewpoint character knows this)',
    unclear: ' (unclear whether the viewpoint character knows this)',
    knowledge: '## What the character knows',
    future: '# Settled future',
    futureRule: 'None of this has happened yet. Do not contradict it, let characters know it, ' +
      'or give it away in the text.',
    possible: '# Possible future',
    possibleRule: 'Each of these only happens in one line of the story. Do not treat it as ' +
      'settled, let characters know it, or give it away in the text.',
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
  let ahead: 'future' | 'possible' | undefined;
  const knowledge = [
    ...result.items.flatMap(({ recall }) => recall ?? []),
    ...result.beliefs.map(({ belief }) => belief),
  ];
  const addKnowledge = () => {
    if (knowledge.length) {
      parts.push(...(section ? [] : [texts.background]), texts.knowledge, knowledge.join('\n'));
    }
  };
  // Only what the author added on purpose. The scene itself needs no such remark.
  const markAwareness = ({ notices, reasons, when }: ContextItem) =>
    isAhead(when?.time) ||
      !reasons.some(({ kind }) => kind === 'pinned' || kind === 'required')
      ? ''
      : (notices.includes('knowledge-unrecorded') ? texts.unrecorded : '') +
        (notices.includes('knowledge-undecided') ? texts.unclear : '');
  const mark = (item: ContextItem) => markEntry(item) + markAwareness(item);
  // The line of a relation already says when it holds.
  const markEntry = ({ notices, detail, relation, when: time }: ContextItem) => {
    const when = relation === undefined ? time : undefined;
    return markText(notices, detail, when);
  };
  const markText = (
    notices: ContextItem['notices'], detail: ContextItem['detail'], when: ContextItem['when'],
  ) =>
    (notices.includes('unsettled') ? texts.draft : '') +
    (detail === 'summary' ? texts.summary : '') +
    (notices.includes('ambiguous-name') ? texts.ambiguous : '') +
    (when?.time === 'undecided' ? texts.undecided : '') + (when?.isEnded ? texts.ended : '');
  for (const item of result.items) {
    // The future comes last and apart, so that nothing reads it as something that happened.
    const time = item.when?.time;
    if (time === 'future' || time === 'possible') {
      if (!ahead) {
        addKnowledge();
      }
      if (ahead !== time) {
        ahead = time;
        parts.push(texts[time], time === 'future' ? texts.futureRule : texts.possibleRule);
      }
    } else {
      if (!section) {
        parts.push(texts.background);
      }
      if (section !== item.section) {
        section = item.section;
        parts.push('## ' + texts.sections[section]);
      }
    }
    const [heading, ...rest] = item.text.split('\n');
    parts.push([
      heading + mark(item), ...(item.relation ? ['', item.relation] : []),
      ...(item.attitudes ? ['', item.attitudes.map((line) => '- ' + line).join('\n')] : []),
      ...(item.inherited ? ['', item.inherited.map((line) => '- ' + line).join('\n')] : []), ...rest,
    ].join('\n'));
  }
  if (!ahead) {
    addKnowledge();
  }
  const limits = (['free', 'propose', 'keep'] as const)
    .filter((key) => task.limits?.[key].trim())
    .map((key) => '- ' + texts[key] + (texts === TEXTS.zh ? '：' : ': ') + task.limits![key].trim());
  const instructions = [result.modeInstruction ?? '', task.instruction.trim(), limits.join('\n')]
    .filter(Boolean);
  if (instructions.length) {
    parts.push(texts.instruction, ...instructions);
  }
  // A format alone asks for nothing, so it only joins something to reply to.
  if (parts.length && replyFormat) {
    parts.push(texts.replyFormat, replyFormat);
  }
  return parts.length ? parts.join('\n\n') + '\n' : '';
}
