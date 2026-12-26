import { findFieldValue } from './field-values';
import type { ProjectIndex } from './project-index';
import { isRelationType } from './relation-kinds';

/** Which members a relation between groups also applies to. */
export const MEMBER_ENDS = ['from', 'to', 'both'] as const;
export type MemberEnds = typeof MEMBER_ENDS[number];

export interface ValueSuggestions {
  start: number;
  end: number;
  items: string[];
}

/** Suggests the values of fields that only accept a few words. */
export function suggestValues(
  text: string, offset: number, index: Pick<ProjectIndex, 'config'>,
): ValueSuggestions | undefined {
  const members = findFieldValue(text, offset, 'applies_to_members', index);
  const loop = members ? undefined : findFieldValue(text, offset, 'loop_start', index);
  const found = members && isRelationType(members.type) ? members
    : loop?.type?.references.some(({ isStoryOrder }) => isStoryOrder) ? loop : undefined;
  if (!found) {
    return undefined;
  }
  const { start, end } = found;
  const query = text.slice(start, offset).toLowerCase();
  return {
    start, end,
    items: (members ? [...MEMBER_ENDS] : ['true']).filter((item) => item.startsWith(query)),
  };
}
