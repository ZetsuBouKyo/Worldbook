import type { KnowledgeState } from '../core/knowledge-fields';
import type { Knowledge } from '../narrative/knowledge';

type Levels = readonly [low: string, middle: string, high: string];

// The tool never decides by chance whether a character remembers. It describes the strength, and
// the author or the AI decides when it matters.
const TEXTS: Record<'zh' | 'en', Record<KnowledgeState, { verb: string; levels: Levels }>> = {
  zh: {
    knows: {
      verb: '知道',
      levels: ['平常想不起來，遇到相關的事才會想起', '記得大概，細節要想一下', '記得清楚，很難被騙'],
    },
    suspects: {
      verb: '懷疑',
      levels: ['一閃而過，很快就忘', '偶爾會想起，還不確定', '一直放在心上，會主動查證'],
    },
    mistaken: {
      verb: '誤信',
      levels: ['半信半疑，一點就破', '大致相信，有力的證據才會動搖', '深信不疑，看到證據也會找理由'],
    },
    can_infer: {
      verb: '還沒想到，但可能推理出來',
      levels: ['要有人明確提醒', '需要一些提示', '幾乎下意識就會想通'],
    },
  },
  en: {
    knows: {
      verb: 'knows',
      levels: ['forgotten until something related comes up', 'remembers the outline',
        'remembers clearly and is hard to fool'],
    },
    suspects: {
      verb: 'suspects',
      levels: ['a passing thought', 'thinks of it now and then', 'keeps it in mind and looks into it'],
    },
    mistaken: {
      verb: 'wrongly believes',
      levels: ['easily corrected', 'needs strong evidence to doubt it', 'explains away any evidence'],
    },
    can_infer: {
      verb: 'has not realized, but could work out',
      levels: ['only with a clear hint', 'with some hints', 'almost without thinking'],
    },
  },
};

/** One line on what a character makes of something. `subject` is a name or their own version. */
export function describeKnowledge(
  character: string, { as, strength }: Knowledge, subject: string, language: string,
): string {
  const isChinese = /^zh/i.test(language);
  const { verb, levels } = TEXTS[isChinese ? 'zh' : 'en'][as];
  const level = levels[strength <= 33 ? 0 : strength <= 66 ? 1 : 2];
  const [name, content] = [character, subject].map((text) => text.replace(/\s+/g, ' ').trim());
  return isChinese
    ? `- ${name}${verb}（${strength}／100，${level}）：${content}`
    : `- ${name} ${verb} (${strength}/100, ${level}): ${content}`;
}
