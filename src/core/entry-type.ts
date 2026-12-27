import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, parseDocument } from 'yaml';
import { readFrontMatter } from './entry';
import { toFields, toYaml } from './rename';
import type { TextChange } from './summary-hash';

/**
 * Changes only the type in the front matter. The ID keeps the prefix of the earlier type. Returns
 * undefined when the present form cannot be changed safely.
 */
export function changeType(markdown: string, type: string): TextChange | undefined {
  const header = readFrontMatter(markdown);
  const before = header && toFields(header.source);
  if (!header || !before) {
    return undefined;
  }
  const { source, offset } = header;
  const doc = parseDocument(source);
  if (!isMap(doc.contents)) {
    return undefined;
  }
  const node = doc.get('type', true);
  let [start, end, text] = [source.length, source.length, ''];
  if (!doc.has('type')) {
    text = 'type: ' + toYaml(type) + (source.includes('\r\n') ? '\r\n' : '\n');
  } else if (isScalar(node) && node.range) {
    [start, end] = node.range;
    // An empty field has no space after its colon yet.
    text = (source[start - 1] === ':' ? ' ' : '') + toYaml(type);
  } else {
    return undefined;
  }
  // Read the result again, so that an unusual way of writing never damages the entry.
  const after = toFields(source.slice(0, start) + text + source.slice(end));
  return after && isDeepStrictEqual(after, { ...before, type })
    ? { start: offset + start, end: offset + end, text }
    : undefined;
}
