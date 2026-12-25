import { isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml';

/** A value of the front matter: plain text, a list or nested fields. */
export type PropertyValue =
  | { text: string }
  | { items: PropertyValue[] }
  | { fields: Property[] };

export interface Property {
  key: string;
  value: PropertyValue;
}

/**
 * Lists the fields of the front matter in the order the author wrote them. Numbers and dates keep
 * their spelling, which a conversion to JavaScript values would change.
 */
export function readProperties(source: string): Property[] {
  const doc = parseDocument(source);

  function readText(node: unknown): string {
    if (!isScalar(node)) {
      return node === null || node === undefined ? '' : String(node);
    }
    const { value } = node;
    if (typeof value === 'string') {
      return value.trimEnd();
    }
    return value === null || value === undefined ? '' : node.source ?? String(value);
  }

  // `parents` stops an anchor that contains itself.
  function readValue(node: unknown, parents: readonly unknown[]): PropertyValue {
    if (isAlias(node)) {
      const target = node.resolve(doc);
      return !target || parents.includes(target)
        ? { text: '*' + node.source }
        : readValue(target, parents);
    }
    const path = [...parents, node];
    if (isSeq(node)) {
      return { items: node.items.map((item) => readValue(item, path)) };
    }
    if (isMap(node)) {
      return {
        fields: node.items.map(({ key, value }) =>
          ({ key: readText(key), value: readValue(value, path) })),
      };
    }
    return { text: readText(node) };
  }

  const content = readValue(doc.contents, []);
  return 'fields' in content ? content.fields : [];
}
