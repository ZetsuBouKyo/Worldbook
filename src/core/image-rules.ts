import type { IndexedEntry, ProjectIndex } from './project-index';

/** A path rule from the project configuration that finds the images of an entry. */
export interface ImageRule {
  label: string;
  /** Root-relative path split at slashes, with `*`, `**` and `{field}` still in place. */
  segments: string[];
}

/** One step of a search: any number of folders, or one name that has to match. */
export type PathStep = 'any-folders' | RegExp;

export interface ImageSearch {
  label: string;
  /** Each search lists the steps from the project root down to the file name. */
  searches: PathStep[][];
  /** Fields without a usable value. The rule is skipped, so it cannot match every entry. */
  missing: string[];
}

const PLACEHOLDER = /\{([^{}]+)\}/g;
const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|svg)$/i;

export function isImageFile(name: string): boolean {
  return IMAGE_FILE.test(name);
}

/** Rules match file names without their extension. */
export function removeExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}

/** Splits a rule, or returns undefined when it could leave the project or has a typing error. */
export function parseImagePath(path: string, referenceFields: readonly string[]):
  string[] | undefined {
  const segments = path.split('/');
  const isValid = segments.every((segment, position) => {
    const literal = segment.replace(PLACEHOLDER, 'x');
    const fields = [...segment.matchAll(PLACEHOLDER)].map((match) => match[1]!);
    return literal !== '' &&
      !/[\\:\x00-\x1f<>|?"{}]|[. ]$/.test(literal) &&
      !/^\.(?:git|worldbook)$/i.test(literal) &&
      (!literal.includes('**') || segment === '**') &&
      // A fixed first folder keeps a rule from walking the whole project.
      (position > 0 || literal === segment && !literal.includes('*')) &&
      fields.every((field) => {
        const [reference, ...rest] = field.split('.');
        return !/[?*/\s]/.test(field) &&
          (!rest.length || rest.length === 1 && rest[0] !== '' &&
            referenceFields.includes(reference!));
      });
  });
  return isValid && segments.length > 1 && segments.at(-1) !== '**' ? segments : undefined;
}

function readValues(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value])
    .filter((item) => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item).trim())
    // Values name one folder or file. Anything else could redirect or widen the search.
    .filter((item) => item && !/[\\/:\x00-\x1f<>|?*"{}]|^\.+$/.test(item));
}

function resolveField(field: string, entry: IndexedEntry, index: ProjectIndex): string[] {
  const [name, target] = field.split('.');
  if (target === undefined) {
    return [...new Set(readValues(entry.fields[field]))];
  }
  const ids = entry.references.find((item) => item.field === name)?.values ?? [];
  return [...new Set(ids.flatMap(({ id }) => index.entriesById.get(id) ?? [])
    .flatMap((item) => readValues(item.fields[target])))];
}

function toStep(segment: string, values: ReadonlyMap<string, string>): PathStep {
  if (segment === '**') {
    return 'any-folders';
  }
  const source = segment.split(/(\*|\{[^{}]+\})/).map((part) => {
    if (part === '*') {
      return '.*';
    }
    const value = part.startsWith('{') ? values.get(part.slice(1, -1))! : part;
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp('^' + source + '$', 'iu');
}

/** Fills the image rules of the entry's type with its front matter values. */
export function planImageSearch(entry: IndexedEntry, index: ProjectIndex): ImageSearch[] {
  const rules = index.config.types.find(({ key }) => key === entry.type)?.images ?? [];
  return rules.map(({ label, segments }) => {
    const fields = [...new Set(segments.flatMap((segment) =>
      [...segment.matchAll(PLACEHOLDER)].map((match) => match[1]!)))];
    // A field used twice in one path has the same value in both places.
    let combinations: ReadonlyMap<string, string>[] = [new Map()];
    const missing: string[] = [];
    for (const field of fields) {
      const values = resolveField(field, entry, index);
      if (!values.length) {
        missing.push(field);
      }
      combinations = combinations.flatMap((known) =>
        values.map((value) => new Map([...known, [field, value]])));
    }
    const searches = missing.length ? [] : combinations.map((values) =>
      segments.map((segment) => toStep(segment, values)));
    return { label, searches, missing };
  });
}

function matchesPath(steps: readonly PathStep[], parts: readonly string[]): boolean {
  const [step, ...rest] = steps;
  const [part, ...others] = parts;
  if (step === undefined || part === undefined) {
    return step === undefined && part === undefined;
  }
  if (step === 'any-folders') {
    // The last part is the file name, which only the last step may match.
    return matchesPath(rest, parts) || others.length > 0 && matchesPath(steps, others);
  }
  return step.test(others.length ? part : removeExtension(part)) && matchesPath(rest, others);
}

/**
 * Finds the other entries whose own image rules match each image. The paths must come from an
 * image search, which has already left out excluded folders.
 */
export function findImageOwners(
  paths: readonly string[],
  current: IndexedEntry,
  index: ProjectIndex,
): IndexedEntry[][] {
  const others = paths.length ? index.entries.filter((entry) => entry !== current) : [];
  const plans = others.map((entry) => ({
    entry, searches: planImageSearch(entry, index).flatMap(({ searches }) => searches),
  })).filter(({ searches }) => searches.length);
  return paths.map((path) => {
    const parts = path.split('/');
    return plans.filter(({ searches }) => searches.some((steps) => matchesPath(steps, parts)))
      .map(({ entry }) => entry);
  });
}

/**
 * Names the folders that tell the images of one group apart. Folders shared by the whole group at
 * the start or end of the path are left out.
 */
export function describeFolders(paths: readonly string[]): string[] {
  const folders = paths.map((path) => path.split('/').slice(0, -1));
  const [first] = folders;
  if (!first) {
    return [];
  }
  const shortest = Math.min(...folders.map((item) => item.length));
  const isShared = (read: (item: string[]) => string | undefined) =>
    folders.every((item) => read(item) === read(first));
  let start = 0;
  while (start < shortest && isShared((item) => item[start])) {
    start++;
  }
  let end = 0;
  while (end < shortest - start && isShared((item) => item.at(-1 - end))) {
    end++;
  }
  return folders.map((item) => item.slice(start, item.length - end).join(' / '));
}
