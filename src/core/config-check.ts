import { isMap, isScalar, isSeq } from 'yaml';
import type { Document, LineCounter } from 'yaml';
import { PROPOSAL_DIRECTORY } from './proposal';

/** Where a setting stands in the file. Lines and columns start at 1. */
export interface ConfigPlace {
  line: number;
  column: number;
  length: number;
}

/** Groups of kinds, for filtering only. The interface gives them a name in its own language. */
export const RELATION_CATEGORIES = [
  'kinship', 'affection', 'conflict', 'hierarchy', 'cooperation', 'debt', 'nature',
] as const;
export type RelationCategory = typeof RELATION_CATEGORIES[number];

/** Something that has no effect, or not the intended one. The project still works. */
export interface ConfigWarning extends ConfigPlace {
  code: 'setting-unknown' | 'prefix-repeated' | 'category-unknown' | 'directory-excluded';
  /** The unknown setting or category, the repeated prefix, or the folder that is not read. */
  name: string;
  /** The setting that was probably meant, the other type with this prefix, or the excluded folder. */
  other?: string;
}

const REFERENCE = [
  'target', 'also', 'many', 'story_order', 'reading_order', 'valid_from', 'valid_until', 'knows',
  'exclusive',
];
const NUMBER = ['label', 'min', 'max'];
/** Settings of each part. `*` stands for names and positions that the author chooses. */
const SETTINGS: Readonly<Record<string, readonly string[]>> = {
  '': [
    'schema_version', 'project_id', 'language', 'name_field', 'search_fields', 'exclude',
    'query_directories', 'ignore_plain_files', 'ignore_references', 'unique_fields', 'context',
    'types',
  ],
  'unique_fields.*': ['field', 'types'],
  context: ['depth', 'modes'],
  'context.modes.*': [
    'label', 'description', 'priority_types', 'depth', 'max_entries', 'max_tokens', 'instruction',
  ],
  'types.*': [
    'label', 'prefix', 'directory', 'template', 'references', 'images', 'kinds', 'attitudes',
    'shared_values', 'fields', 'search', 'context',
  ],
  'types.*.references.*': REFERENCE,
  'types.*.images.*': ['label', 'path'],
  'types.*.fields.*': ['values', 'many'],
  'types.*.kinds.*': ['label', 'from', 'to', 'mutual', 'membership', 'categories'],
  'types.*.attitudes.*': NUMBER,
  'types.*.shared_values.*': [...NUMBER, 'by_direction'],
};
const OPEN = [
  'types', 'types.*.references', 'types.*.attitudes', 'types.*.shared_values', 'types.*.fields',
  'context.modes',
];

/** Counts the letters to add, remove or replace to get from one word to the other. */
function getDistance(from: string, to: string): number {
  let row = Array.from({ length: to.length + 1 }, (_, position) => position);
  for (let i = 1; i <= from.length; i++) {
    const next = [i];
    for (let j = 1; j <= to.length; j++) {
      next.push(Math.min(
        row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (from[i - 1] === to[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[to.length]!;
}

function findSimilar(name: string, known: readonly string[]): string | undefined {
  const [best] = known.map((item) => ({ item, distance: getDistance(name.toLowerCase(), item) }))
    .filter(({ item, distance }) => distance <= 2 && distance < item.length / 2 + 1)
    .sort((a, b) => a.distance - b.distance);
  return best?.item;
}

function getPlace(node: unknown, lines: LineCounter): ConfigPlace {
  const range = isScalar(node) ? node.range : undefined;
  const { line, col } = lines.linePos(range?.[0] ?? 0);
  return { line: Math.max(line, 1), column: Math.max(col, 1), length: range ? range[1] - range[0] : 0 };
}

/** Finds the setting that a path such as `country.references.chapters` names, or its nearest parent. */
export function findSetting(doc: Document.Parsed, lines: LineCounter, field: string): ConfigPlace {
  const steps = field.split(/[.[\]]+/).filter(Boolean);
  const walk = (start: unknown) => {
    let [node, key, depth] = [start, undefined as unknown, 0];
    for (const step of steps) {
      if (isMap(node)) {
        const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === step);
        if (!pair) {
          break;
        }
        [node, key] = [pair.value, pair.key];
      } else if (isSeq(node) && node.items[Number(step)]) {
        node = node.items[Number(step)];
        // An item without text of its own stands where the list does.
        key = isScalar(node) ? node : isMap(node) && node.items[0]?.key || key;
      } else {
        break;
      }
      depth++;
    }
    return { key, depth };
  };
  // Paths of a type start with its name, without `types`.
  const [top, type] = [walk(doc.contents), walk(isMap(doc.contents) ? doc.get('types') : undefined)];
  return getPlace((type.depth > top.depth ? type : top).key, lines);
}

/** Lists misspelled settings, prefixes that several types share, and types that are never read. */
export function checkSettings(doc: Document.Parsed, lines: LineCounter): ConfigWarning[] {
  const warnings: ConfigWarning[] = [];
  const visit = (node: unknown, path: string) => {
    const join = (step: string) => path ? path + '.' + step : step;
    if (isSeq(node)) {
      node.items.forEach((item) => visit(item, join('*')));
      if (path === 'types.*.kinds.*.categories') {
        for (const item of node.items) {
          const name = isScalar(item) ? String(item.value).trim() : '';
          if (isScalar(item) && !RELATION_CATEGORIES.some((category) => category === name)) {
            const other = findSimilar(name, RELATION_CATEGORIES);
            warnings.push({
              code: 'category-unknown', name, ...(other ? { other } : {}), ...getPlace(item, lines),
            });
          }
        }
      }
    } else if (isMap(node)) {
      for (const { key, value } of node.items) {
        const name = isScalar(key) ? String(key.value) : '';
        const known = SETTINGS[path];
        if (known && !known.includes(name)) {
          const other = findSimilar(name, known);
          warnings.push({
            code: 'setting-unknown', name, ...(other ? { other } : {}), ...getPlace(key, lines),
          });
        } else if (known || OPEN.includes(path)) {
          visit(value, join(OPEN.includes(path) ? '*' : name));
        }
      }
    }
  };
  visit(doc.contents, '');

  const types = isMap(doc.contents) ? doc.get('types') : undefined;
  const exclude = isMap(doc.contents) ? doc.get('exclude') : undefined;
  const excluded = [PROPOSAL_DIRECTORY, ...(isSeq(exclude) ? exclude.items : []).flatMap((item) =>
    isScalar(item) && typeof item.value === 'string' ? [item.value.trim()] : [])];
  const checkDirectory = (place: unknown) => {
    if (!isScalar(place) || typeof place.value !== 'string') {
      return;
    }
    const directory = place.value.trim();
    // Excluding a folder inside the directory is a choice. Excluding all of it hides every file.
    const other = excluded.find((folder) =>
      folder && (directory + '/').toLowerCase().startsWith(folder.toLowerCase() + '/'));
    if (other !== undefined) {
      warnings.push({
        code: 'directory-excluded', name: directory, other, ...getPlace(place, lines),
      });
    }
  };
  const queried = isMap(doc.contents) ? doc.get('query_directories') : undefined;
  (isSeq(queried) ? queried.items : []).forEach(checkDirectory);
  const owners = new Map<string, string>();
  for (const { key, value } of isMap(types) ? types.items : []) {
    checkDirectory(isMap(value) ? value.get('directory', true) : undefined);
    const node = isMap(value) ? value.get('prefix', true) : undefined;
    if (isScalar(node) && typeof node.value === 'string') {
      const prefix = node.value.trim();
      const other = owners.get(prefix);
      if (other !== undefined) {
        warnings.push({ code: 'prefix-repeated', name: prefix, other, ...getPlace(node, lines) });
      } else {
        owners.set(prefix, String(isScalar(key) ? key.value : ''));
      }
    }
  }
  return warnings;
}
