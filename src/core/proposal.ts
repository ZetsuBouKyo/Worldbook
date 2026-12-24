/** Always left out of the index, even when the configuration does not exclude it. */
export const PROPOSAL_DIRECTORY = 'notes/proposals';

export interface ProposalTask {
  mode: string;
  instruction: string;
  /** Entries that were given as background, by ID. */
  sources: readonly string[];
}

/** Stores a reply word for word beside the task it answers. Nothing in it becomes settled. */
export function renderProposal(
  language: string,
  date: Date,
  reply: string,
  task: ProposalTask,
): string {
  const isChinese = /^zh/i.test(language);
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0')).join('-');
  const instruction = task.instruction.trim().replace(/\r?\n/g, '\n> ');
  const text = isChinese
    ? {
        title: '# 待審提案', task: '## 來源任務', mode: '模式：', sources: '背景：',
        review: '## 審閱',
        checks: ['新條目', '既有資料更動', '未決假設', '跨故事影響'],
        decision: '決定（採用／修改後採用／保留靈感／否決）：',
        reply: '## 回覆原文',
      }
    : {
        title: '# Proposal to review', task: '## Task', mode: 'Mode: ', sources: 'Background: ',
        review: '## Review',
        checks: ['New entries', 'Changes to existing entries', 'Open assumptions',
          'Effects on other stories'],
        decision: 'Decision (adopt / adopt with changes / keep as an idea / reject): ',
        reply: '## Original reply',
      };
  return [
    '---\nproposal_status: pending\ncreated: ' + day + '\n---',
    text.title,
    text.task,
    text.mode + task.mode,
    instruction && '> ' + instruction,
    task.sources.length ? text.sources + task.sources.join(', ') : '',
    text.review,
    text.checks.map((item) => '- [ ] ' + item).join('\n'),
    text.decision.trimEnd(),
    text.reply,
    reply.trim(),
  ].filter(Boolean).join('\n\n') + '\n';
}
