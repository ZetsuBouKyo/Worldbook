import { posix } from 'node:path';
import type { SourcePosition } from '../core/entry-parser';
import { buildProjectIndex, parseEntryFile } from '../core/project-index';
import type {
  EntrySource, FileProblem, IndexedEntry, ProjectDiagnostic, ProjectIndex,
} from '../core/project-index';
import { maskNonProse } from '../core/wikilinks';
import { checkStory } from './story-check';

/** A link that names a file instead of an ID. */
export interface PathLink extends SourcePosition {
  entry: IndexedEntry;
  /** The path as the author wrote it. */
  target: string;
  /** Line that contains the link, without the space around it. */
  excerpt: string;
}

// Inline links and images, link definitions, and HTML attributes.
const PATH_LINK = new RegExp([
  /\]\([ \t]*(?:<([^<>\r\n]+)>|([^\s<>()]+(?:\([^\s()]*\)[^\s()]*)*))/,
  /^[ \t]{0,3}\[[^\]\r\n]+\]:[ \t]*(?:<([^<>\r\n]+)>|(\S+))/,
  /<[a-z][^<>]*?\s(?:src|href)=["']([^"'\r\n]+)/,
].map(({ source }) => source).join('|'), 'gim');

/** Resolves a link to a path in the project. Web addresses and headings have none. */
function resolvePath(target: string, from: string): string | undefined {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) {
    return undefined;
  }
  let path = target.replace(/[?#].*$/, '');
  try {
    path = decodeURI(path);
  } catch {
    // A bare "%" is part of the name.
  }
  // VS Code reads a leading slash as the project root.
  return posix.normalize(path.startsWith('/') ? path.slice(1) : posix.dirname(from) + '/' + path);
}

/** Lists links by path, in this entry and in others, that stop working when its file moves. */
export function findBrokenPaths(
  index: Pick<ProjectIndex, 'entries'>, moved: IndexedEntry, path: string,
): PathLink[] {
  if (path === moved.path) {
    return [];
  }
  const isMoved = (target: string | undefined) => target?.toLowerCase() === moved.path.toLowerCase();
  return index.entries.flatMap((entry) => {
    const { body, bodyLine } = entry;
    return [...maskNonProse(body).matchAll(PATH_LINK)].flatMap((match): PathLink[] => {
      const target = match.slice(1).find((part) => part !== undefined)!;
      const before = resolvePath(target, entry.path);
      const after = entry.path === moved.path ? resolvePath(target, path) : before;
      if (before === undefined ||
          (isMoved(before) ? after?.toLowerCase() === path.toLowerCase() : after === before)) {
        return [];
      }
      const start = match.index + match[0].lastIndexOf(target);
      const lineStart = body.lastIndexOf('\n', start - 1) + 1;
      return [{
        entry, target,
        line: bodyLine + body.slice(0, start).split('\n').length - 1,
        column: start - lineStart + 1,
        excerpt: body.slice(lineStart).split('\n', 1)[0]!.trim(),
      }];
    });
  });
}

/**
 * Checks the project as if the entry already had its new text and place, and lists only what was
 * no problem before. Nothing is written.
 */
export function findNewProblems(
  index: ProjectIndex, changed: IndexedEntry, source: EntrySource,
): FileProblem[] {
  const list = (project: ProjectIndex) => [...project.problems, ...checkStory(project)];
  // Lines can move, so they do not tell problems apart.
  const getKey = (path: string, { code, field, id, section, value }: ProjectDiagnostic) =>
    JSON.stringify([path === changed.path ? source.path : path, code, field, id, section, value]);
  const known = new Set(list(index).flatMap(({ path, diagnostics }) =>
    diagnostics.map((item) => getKey(path, item))));
  const indexed = new Set(index.entries.map(({ path }) => path));
  const after = buildProjectIndex(index.root, index.config, [
    ...index.entries.filter(({ path }) => path !== changed.path)
      .map((entry) => ({ path: entry.path, entry, diagnostics: [] })),
    // Damaged files have no entry, but references to them are still not called missing.
    ...index.problems.filter(({ path }) => !indexed.has(path))
      .map(({ path }) => ({ path, diagnostics: [] })),
    parseEntryFile(source, index.config),
  ]);
  return list(after).flatMap(({ path, diagnostics }) => {
    const added = diagnostics.filter((item) => !known.has(getKey(path, item)));
    return added.length ? [{ path, diagnostics: added }] : [];
  });
}
