export function getEntryName(
  id: string,
  fields: Readonly<Record<string, unknown>>,
  nameField: string,
): string {
  const name = fields[nameField];
  return typeof name === 'string' && name.trim() ? name.trim() : id;
}

const EXCERPT_LENGTH = 40;

/** Returns the first line of prose, so that unnamed drafts can be told apart. */
export function getEntryExcerpt(body: string): string | undefined {
  for (const line of body.split(/\r?\n/)) {
    const text = /^\s*#/.test(line) ? '' : line.replace(/^\s*(?:>\s*|[-*+]\s+)*/, '').trim();
    if (text) {
      const characters = [...text];
      return characters.length > EXCERPT_LENGTH
        ? characters.slice(0, EXCERPT_LENGTH).join('') + '…'
        : text;
    }
  }
  return undefined;
}
