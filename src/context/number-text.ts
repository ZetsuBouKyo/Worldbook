import type { NumberField } from '../core/project-config';
import type { CurrentNumber } from '../narrative/numbers';

/** The range that gives a number its meaning. Empty when the project sets no limits. */
export function describeRange({ min, max }: NumberField, language: string): string {
  const isChinese = /^zh/i.test(language);
  if (min !== undefined && max !== undefined) {
    return isChinese ? min + '～' + max : min + ' to ' + max;
  }
  if (min !== undefined) {
    return isChinese ? '至少 ' + min : 'at least ' + min;
  }
  return max === undefined ? '' : isChinese ? '至多 ' + max : 'at most ' + max;
}

/** For example `affection 20 (0 to 100), respect undecided`. */
export function describeNumbers(numbers: readonly CurrentNumber[], language: string): string {
  const isChinese = /^zh/i.test(language);
  return numbers.map(({ field, value }) => {
    const label = field.label.replace(/\s+/g, ' ');
    if (value === undefined) {
      return label + (isChinese ? '未定' : ' undecided');
    }
    const range = describeRange(field, language);
    return label + ' ' + value + (range ? isChinese ? '（' + range + '）' : ' (' + range + ')' : '');
  }).join(isChinese ? '，' : ', ');
}

/** One line on what a character makes of another one. */
export function describeAttitude(
  from: string, to: string, numbers: readonly CurrentNumber[], language: string,
): string {
  const [start, end] = [from, to].map((name) => name.replace(/\s+/g, ' ').trim());
  return start + ' → ' + end + (/^zh/i.test(language) ? '，' : ', ') +
    describeNumbers(numbers, language);
}
