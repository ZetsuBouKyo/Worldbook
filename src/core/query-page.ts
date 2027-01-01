import { parseDocument } from 'yaml';
import { readFrontMatter } from './entry';
import { findHeadings } from './headings';

/** What queries read from a file. Entries fit this too. */
export interface QueryItem {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  name: string;
  /** Only entries have one. An `id` of any other file is a field like the rest. */
  id?: string;
  fields: Readonly<Record<string, unknown>>;
}

function readFields(source: string): QueryItem['fields'] {
  const doc = parseDocument(source);
  if (doc.errors.length) {
    return {};
  }
  try {
    const data: unknown = doc.toJS();
    return data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};
  } catch {
    // Unresolved anchors and alias expansion past the YAML limit fail only when converting.
    return {};
  }
}

/**
 * Reads a file of `query_directories`, which is listed in queries without being an entry.
 * `text` is undefined when the file could not be read. Broken fields count as not filled in.
 */
export function readQueryPage(path: string, text = ''): QueryItem {
  const header = readFrontMatter(text);
  const body = header?.body ?? text.replace(/^\uFEFF/, '');
  const title = findHeadings(body).find(({ start }) =>
    body.slice(body.lastIndexOf('\n', start - 1) + 1, start).trim() === '#');
  return {
    path,
    name: title?.text ?? path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, ''),
    fields: header ? readFields(header.source) : {},
  };
}
