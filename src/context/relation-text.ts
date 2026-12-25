import type { RelationNature, RelationState } from '../narrative/relations';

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
  from: string, to: string, { kind, roles, isMutual }: RelationNature,
  state: RelationState | undefined, language: string,
): string {
  const isChinese = /^zh/i.test(language);
  const clean = (text = '') => text.replace(/\s+/g, ' ').trim();
  const inBrackets = (text: string) => isChinese ? '（' + text + '）' : ' (' + text + ')';
  const describeEnd = (end: string, role?: string) =>
    clean(end) + (clean(role) ? inBrackets(clean(role)) : '');
  const start = describeEnd(from, roles.from);
  const name = clean(kind);
  const mark = state && STATES[isChinese ? 'zh' : 'en'][state.endsHere ? 'endsHere' : state.state];
  // A full-width bracket already leaves room before the arrow.
  return start + (start.endsWith('）') ? '' : ' ') + (isMutual ? '↔ ' : '→ ') +
    describeEnd(to, roles.to) + (name ? (isChinese ? '，' : ', ') + name : '') +
    (mark ? inBrackets(mark) : '');
}
