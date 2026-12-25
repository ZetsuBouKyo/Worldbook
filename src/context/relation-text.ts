import type { RelationState } from '../narrative/relations';

const STATES = {
  zh: {
    active: '成立', endsHere: '成立，在此結束', ended: '已結束', later: '尚未開始', undecided: '先後未定',
  },
  en: {
    active: 'in force', endsHere: 'in force, ends here', ended: 'ended', later: 'not started',
    undecided: 'order not decided',
  },
};

/** One line that says who relates to whom, and whether it holds at the story position. */
export function describeRelation(
  from: string, to: string, kind: string | undefined, state: RelationState | undefined,
  language: string,
): string {
  const isChinese = /^zh/i.test(language);
  const [start, end, name] = [from, to, kind ?? ''].map((text) => text.replace(/\s+/g, ' ').trim());
  const mark = state && STATES[isChinese ? 'zh' : 'en'][state.endsHere ? 'endsHere' : state.state];
  return start + ' → ' + end + (name ? (isChinese ? '，' : ', ') + name : '') +
    (mark ? isChinese ? '（' + mark + '）' : ' (' + mark + ')' : '');
}
