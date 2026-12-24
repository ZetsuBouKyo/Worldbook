import { isScalar, parseDocument, visit } from 'yaml';
import { isGeneratedId, readFrontMatter } from './entry';
import type { LinkToken } from './wikilinks';

/**
 * Finds values anywhere in the front matter that have the form of a generated ID. They need no
 * declaration, so they only help to read a file: callers must not treat them as references.
 * Other text can have the same form, so a value means something only when an entry uses that ID.
 */
export function findFrontMatterIds(markdown: string): LinkToken[] {
  const header = readFrontMatter(markdown);
  if (!header) {
    return [];
  }
  const doc = parseDocument(header.source);
  if (doc.errors.length) {
    return [];
  }
  const ids: LinkToken[] = [];
  visit(doc, {
    Pair(_, { key }, path) {
      // The entry's own ID. A nested `id` can still name another entry.
      return path.length === 2 && isScalar(key) && key.value === 'id' ? visit.SKIP : undefined;
    },
    Scalar(key, { value, range }) {
      if (key === 'key' || typeof value !== 'string' || !range || !isGeneratedId(value)) {
        return;
      }
      // The range includes quotes, which are not part of the ID.
      const inner = header.source.slice(range[0], range[1]).indexOf(value);
      if (inner !== -1) {
        const start = header.offset + range[0] + inner;
        ids.push({ id: value, start, end: start + value.length });
      }
    },
  });
  return ids;
}
