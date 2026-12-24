export function getEntryName(
  id: string,
  fields: Readonly<Record<string, unknown>>,
  nameField: string,
): string {
  const name = fields[nameField];
  return typeof name === 'string' && name.trim() ? name.trim() : id;
}
