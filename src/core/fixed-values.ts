import { isScalar, parseDocument } from 'yaml';
import { findFieldItem, findFieldValue } from './field-values';
import type { FieldItem } from './field-values';
import type { FieldChoice } from './project-config';
import type { ProjectIndex } from './project-index';
import { isRelationType } from './relation-kinds';
import { toYaml } from './rename';

export const STATUSES = ['idea', 'draft', 'spec', 'deprecated'] as const;
export const NAME_STATUSES = ['unnamed', 'temporary', 'confirmed'] as const;
export const VISIBILITIES = ['author', 'player'] as const;
export const EXTERNAL_USES = ['allowed', 'confirm', 'forbidden'] as const;

/** Which members a relation between groups also applies to. */
export const MEMBER_ENDS = ['from', 'to', 'both'] as const;
export type MemberEnds = typeof MEMBER_ENDS[number];

export interface ValueSuggestions {
  start: number;
  end: number;
  /** Written as YAML, so text that needs quotes has them. */
  items: string[];
  /** Set for fields of Worldbook itself, whose words have an explanation. */
  builtIn?: string;
  /** Set for fields that the project declares. Their words explain themselves. */
  isOwn?: true;
}

/** Fields of every entry that only accept a few words. */
const BUILT_IN: Readonly<Record<string, readonly string[]>> = {
  status: STATUSES, name_status: NAME_STATUSES,
  visibility: VISIBILITIES, external_use: EXTERNAL_USES,
};

function write(value: FieldChoice, place: FieldItem['place'], isMany: boolean): string {
  const item = typeof value === 'string' ? toYaml(value, isMany) : String(value);
  return isMany && place === 'line' ? '[' + item + ']' : item;
}

/** Whether the text already is one of the choices, whichever way it is quoted. */
function isChoice(text: string, choices: readonly FieldChoice[]): boolean {
  const doc = parseDocument(text);
  const value: unknown = doc.errors.length || !isScalar(doc.contents) ? undefined : doc.contents.value;
  return choices.some((choice) => choice === value);
}

/** Suggests the values that the type declares for a field, or those of a field of Worldbook. */
function suggestChoices(
  text: string, offset: number, index: Pick<ProjectIndex, 'config'>,
): ValueSuggestions | undefined {
  const found = findFieldItem(text, offset, index);
  // Files without a type may use these names in their own way.
  if (!found?.type) {
    return undefined;
  }
  const { field, type, start, end, place } = found;
  const own = type.fields.find((item) => item.field === field);
  const choices = own ? own.values : Object.hasOwn(BUILT_IN, field) ? BUILT_IN[field] : undefined;
  const isMany = own?.isMany === true;
  if (!choices || !isMany && place !== 'line') {
    return undefined;
  }
  const isFilled = isChoice(text.slice(start, end), choices);
  const query = text.slice(start, offset).replace(/^["']/, '').toLowerCase();
  const matches = choices.filter((choice) => String(choice).toLowerCase().includes(query));
  return {
    start, end,
    // A finished value, or one that is not in the list, can be replaced with any other.
    items: (isFilled || !matches.length ? choices : matches)
      .map((choice) => write(choice, place, isMany)),
    ...(own ? { isOwn: true } : { builtIn: field }),
  };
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
    return suggestChoices(text, offset, index);
  }
  const { start, end } = found;
  const query = text.slice(start, offset).toLowerCase();
  return {
    start, end,
    items: (members ? [...MEMBER_ENDS] : ['true']).filter((item) => item.startsWith(query)),
  };
}
