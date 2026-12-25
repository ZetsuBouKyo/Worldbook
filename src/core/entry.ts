import { randomInt } from 'node:crypto';
import { Document, isMap, parseDocument } from 'yaml';
import { getEntryName } from './entry-name';
import type { EntryType } from './project-config';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const MAX_ATTEMPTS = 16;
export class IdAllocationError extends Error {}

function randomCode(): string {
  return Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

/** Whether an ID has the form this tool generates. Other IDs are chosen by the author. */
export function isGeneratedId(id: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N}_-]*_[a-z0-9]{12}$/u.test(id);
}

export async function allocateEntryId(
  prefix: string,
  tryCreate: (id: string) => Promise<boolean>,
  nextCode: () => string = randomCode,
): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const code = nextCode();
    if (!/^[a-z0-9]{12}$/.test(code)) {
      throw new IdAllocationError();
    }
    const id = prefix + '_' + code;
    if (await tryCreate(id)) {
      return id;
    }
  }
  throw new IdAllocationError();
}

export interface EntryTemplate {
  /** YAML fields that every new entry of the type starts with, as the author wrote them. */
  fields: string;
  body: string;
}

function readFields(source: string): Document | undefined {
  const doc = parseDocument(source);
  if (doc.errors.length || doc.contents !== null && !isMap(doc.contents)) {
    return undefined;
  }
  return doc as Document;
}

/** Separates the fields of a template from its text. Returns undefined when they are not valid. */
export function readTemplate(markdown: string): EntryTemplate | undefined {
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const header = readFrontMatter(text);
  if (!header) {
    return { fields: '', body: text };
  }
  return readFields(header.source)
    ? { fields: header.source, body: header.body.replace(/^\n+/, '') }
    : undefined;
}

/**
 * Writes a new entry. The ID, type and name are always set here. Everything else, also the order
 * and the comments, comes from `templateFields`.
 */
export function renderEntry(
  id: string,
  type: EntryType,
  nameField: string,
  name: string,
  content: string,
  templateFields = '',
): string {
  const title = name.replace(/[\r\n]+/g, ' ').trim();
  const doc = readFields(templateFields) ?? new Document();
  const fields = {
    id,
    type: type.key,
    status: doc.get('status') ?? 'draft',
    [nameField]: title,
    name_status: title ? 'temporary' : 'unnamed',
  };
  doc.contents ??= doc.createNode({});
  const { contents } = doc;
  // The author's fields stay in place, and what the template leaves out goes in front of them.
  const missing = new Document({});
  for (const [key, value] of Object.entries(fields)) {
    (doc.has(key) ? doc : missing).set(key, value);
  }
  if (isMap(contents) && isMap(missing.contents)) {
    contents.items.unshift(...missing.contents.items);
  }
  const heading = getEntryName(id, fields, nameField);
  const header = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  return '---\n' + header + '---\n\n# ' + heading + '\n\n' + content;
}

export interface FrontMatter {
  source: string;
  /** Offset of `source` within the whole Markdown text, for mapping YAML positions back. */
  offset: number;
  /** Markdown after the closing line. */
  body: string;
}

/** Returns the YAML between the opening and closing `---` lines when the file starts with one. */
export function readFrontMatter(markdown: string): FrontMatter | undefined {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(markdown);
  if (header?.[1] === undefined || header.index !== 0) {
    return undefined;
  }
  return {
    source: header[1],
    offset: header[0].indexOf('\n') + 1,
    body: markdown.slice(header[0].length),
  };
}

// Imported entries can have a descriptive filename or a prefix from an earlier type.
export function readExistingId(markdown: string): string | undefined {
  const header = readFrontMatter(markdown);
  if (!header?.source) {
    return undefined;
  }
  const value = parseDocument(header.source).get('id');
  return typeof value === 'string' ? value : undefined;
}
