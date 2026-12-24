import { randomInt } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { getEntryName } from './entry-name';
import type { EntryType } from './project-config';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const MAX_ATTEMPTS = 16;
export class IdAllocationError extends Error {}

function randomCode(): string {
  return Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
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

export function renderEntry(
  id: string,
  type: EntryType,
  nameField: string,
  name: string,
  template: string,
): string {
  const title = name.replace(/[\r\n]+/g, ' ').trim();
  const fields = {
    id,
    type: type.key,
    status: 'draft',
    [nameField]: title,
    name_status: title ? 'temporary' : 'unnamed',
  };
  const heading = getEntryName(id, fields, nameField);
  return '---\n' + stringify(fields) + '---\n\n# ' + heading + '\n\n' + template;
}

// Imported entries can have a descriptive filename or a prefix from an earlier type.
export function readExistingId(markdown: string): string | undefined {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(markdown);
  if (!header?.[1] || header.index !== 0) {
    return undefined;
  }
  const value = parseDocument(header[1]).get('id');
  return typeof value === 'string' ? value : undefined;
}
