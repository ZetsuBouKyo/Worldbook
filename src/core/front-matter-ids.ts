import { isPair, isScalar, parseDocument, visit } from 'yaml';
import type { Document } from 'yaml';
import { isGeneratedId, readFrontMatter } from './entry';
import type { LinkToken } from './wikilinks';

export interface FieldId extends LinkToken {
  /** Names of the fields around the value, from the outside in. */
  path: string[];
}

/** Does the work of findFrontMatterIds on YAML that is already parsed. */
export function listFieldIds(doc: Document, source: string, offset: number): FieldId[] {
  const ids: FieldId[] = [];
  visit(doc, {
    Pair(_, { key }, path) {
      // The entry's own ID. A nested `id` can still name another entry.
      return path.length === 2 && isScalar(key) && key.value === 'id' ? visit.SKIP : undefined;
    },
    Scalar(key, { value, range }, path) {
      if (key === 'key' || typeof value !== 'string' || !range || !isGeneratedId(value)) {
        return;
      }
      // The range includes quotes, which are not part of the ID.
      const inner = source.slice(range[0], range[1]).indexOf(value);
      if (inner !== -1) {
        const start = offset + range[0] + inner;
        const names = path.flatMap((node) =>
          isPair(node) && isScalar(node.key) ? [String(node.key.value)] : []);
        ids.push({ id: value, start, end: start + value.length, path: names });
      }
    },
  });
  return ids;
}

/**
 * Finds values anywhere in the front matter that have the form of a generated ID. They need no
 * declaration. Other text can have the same form, so a value means something only when an entry
 * uses that ID.
 */
export function findFrontMatterIds(markdown: string): FieldId[] {
  const header = readFrontMatter(markdown);
  const doc = header && parseDocument(header.source);
  return header && doc && !doc.errors.length
    ? listFieldIds(doc, header.source, header.offset)
    : [];
}
