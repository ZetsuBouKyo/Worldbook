import type { IndexedEntry, ProjectIndex } from '../core/project-index';
import { isMembership, listAllGroups, listMembers } from './groups';
import type { GroupScope } from './groups';
import { findEnds, findEvent, getNature, holdsAt } from './relation-state';
import type { Relationship } from './relation-state';

/** A relation of a group that also applies to the current entry, because it belongs to the group. */
export interface InheritedRelation extends Relationship {
  /** The group at the end of the relation to which the current entry belongs. */
  group: IndexedEntry;
  /** Only one direction is left, because a relation of its own replaces the other one. */
  isPartial?: true;
  /** A more specific relation replaces it for the other end itself, but not for these members. */
  isOnlyMembers?: true;
}

type End = 'from' | 'to';

/** A relation between exactly two entries. */
interface Link {
  entry: IndexedEntry;
  from: IndexedEntry;
  to: IndexedEntry;
  kind?: string;
  isMutual: boolean;
  /** The ends whose members it also applies to. */
  applies: readonly End[];
}

/** A link in the direction of one pair: the first end stands for the first of the two. */
interface Claim {
  link: Link;
  first: IndexedEntry;
  second: IndexedEntry;
  /** It says that something holds between the two, and not only that something else does not. */
  covers: boolean;
}

const links = new WeakMap<ProjectIndex, ReadonlyMap<IndexedEntry, readonly Link[]>>();

/** Relations by each of their ends. Memberships are no attitude that others could take over. */
function getLinks(index: ProjectIndex): ReadonlyMap<IndexedEntry, readonly Link[]> {
  const known = links.get(index);
  if (known) {
    return known;
  }
  const result = new Map<IndexedEntry, Link[]>();
  for (const entry of index.entries) {
    const ends = entry.status === 'deprecated' ? undefined : findEnds(index, entry);
    const [from, to] = [ends?.from[0], ends?.to[0]];
    if (!from || !to || from === to || ends!.from.length > 1 || ends!.to.length > 1 ||
        isMembership(index, entry)) {
      continue;
    }
    const { kind, isMutual } = getNature(index, entry);
    const members = entry.appliesToMembers?.ends;
    const link: Link = {
      entry, from, to, isMutual, ...(kind ? { kind } : {}),
      applies: members === 'both' ? ['from', 'to'] : members ? [members] : [],
    };
    for (const end of [from, to]) {
      result.set(end, [...(result.get(end) ?? []), link]);
    }
  }
  links.set(index, result);
  return result;
}

/** What members take over from their groups, for one story position. */
export interface Inheritance {
  /** Relations of the groups around an entry that apply to it as well. */
  findInherited(current: IndexedEntry): InheritedRelation[];
  /** Members of the other end of a direct relation to whom it applies as well. */
  findReached(current: IndexedEntry, relation: IndexedEntry): IndexedEntry[];
  /** Relations of groups that a more specific one replaces for its own two ends. */
  findReplaced(relation: IndexedEntry): IndexedEntry[];
}

/** Nothing is written down: every result comes from the relations of groups and their members. */
export function createInheritance(index: ProjectIndex, scope: GroupScope = {}): Inheritance {
  const byEnd = getLinks(index);
  const groups = new Map<IndexedEntry, ReadonlySet<IndexedEntry>>();
  const isInside = (entry: IndexedEntry, group: IndexedEntry) => {
    const known = groups.get(entry) ?? new Set(listAllGroups(index, entry, scope));
    groups.set(entry, known);
    return known.has(group);
  };
  const isAt = (entry: IndexedEntry, end: IndexedEntry) => entry === end || isInside(entry, end);

  /** What a link says about how one entry stands to another. */
  const listClaims = (link: Link, a: IndexedEntry, b: IndexedEntry): Claim[] => {
    const read = (start: End, end: End): Claim[] => {
      const [first, second] = [link[start], link[end]];
      if (!isAt(a, first) || !isAt(b, second)) {
        return [];
      }
      const covers = (a === first || link.applies.includes(start)) &&
        (b === second || link.applies.includes(end));
      // What someone feels about a group itself also decides about its members, even if it does
      // not apply to them.
      return covers || a === first || b === second ? [{ link, first, second, covers }] : [];
    };
    return [...read('from', 'to'), ...(link.isMutual ? read('to', 'from') : [])];
  };
  /** Person to person comes before person to group, and that before group to group. */
  const isCloser = (one: Claim, other: Claim, a: IndexedEntry, b: IndexedEntry) => {
    const count = ({ first, second }: Claim) => Number(first !== a) + Number(second !== b);
    if (count(one) !== count(other)) {
      return count(one) < count(other);
    }
    // Among groups, a smaller one inside the other knows its members better.
    const isWithin = (inner: Claim, outer: Claim) =>
      isAt(inner.first, outer.first) && isAt(inner.second, outer.second);
    return isWithin(one, other) && !isWithin(other, one);
  };
  const listNear = (entry: IndexedEntry) =>
    [entry, ...listAllGroups(index, entry, scope)].flatMap((end) => byEnd.get(end) ?? []);
  const near = new Map<IndexedEntry, readonly Link[]>();
  const getNear = (entry: IndexedEntry) => {
    const known = near.get(entry) ?? [...new Set(listNear(entry))];
    near.set(entry, known);
    return known;
  };
  const holds = ({ entry }: Link) => holdsAt(index, entry, scope.getTime);
  /** Only the same kind replaces, so that authors can tell the result in advance. */
  const isReplaced = (claim: Claim, a: IndexedEntry, b: IndexedEntry) =>
    claim.link.kind !== undefined && getNear(a).some((link) =>
      link !== claim.link && link.kind === claim.link.kind && holds(link) &&
      listClaims(link, a, b).some((other) => isCloser(other, claim, a, b)));

  /** The directions in which a link still says something about two entries. */
  const findDirections = (link: Link, a: IndexedEntry, b: IndexedEntry, start: End) => {
    const end = start === 'from' ? 'to' : 'from';
    const isLeft = (one: IndexedEntry, other: IndexedEntry, isForward: boolean) =>
      (link.isMutual || isForward === (start === 'from')) && listClaims(link, one, other)
        .some((claim) => claim.covers && claim.first === link[isForward ? start : end] &&
          !isReplaced(claim, one, other));
    return { out: isLeft(a, b, true), in: isLeft(b, a, false) };
  };
  const listReached = (link: Link, current: IndexedEntry, start: End) => {
    const end = start === 'from' ? 'to' : 'from';
    return !link.applies.includes(end) ? [] : listMembers(index, link[end], scope)
      .map(({ entry }) => entry).filter((entry) => {
        const { out, in: back } = entry === current ? { out: false, in: false }
          : findDirections(link, current, entry, start);
        return out || back;
      });
  };

  return {
    findInherited: (current) => getNear(current).flatMap((link) =>
      (['from', 'to'] as const).flatMap((start): InheritedRelation[] => {
        const end = start === 'from' ? 'to' : 'from';
        const [group, other] = [link[start], link[end]];
        if (!link.applies.includes(start) || !isInside(current, group) || other === current) {
          return [];
        }
        const members = listReached(link, current, start);
        const left = findDirections(link, current, other, start);
        const isLeft = left.out || left.in;
        if (!isLeft && !members.length) {
          return [];
        }
        const { roles } = getNature(index, link.entry);
        const role = roles[end];
        const [begin, finish] = (['isValidFrom', 'isValidUntil'] as const)
          .map((mark) => findEvent(index, link.entry, mark));
        const isMutual = isLeft ? left.out && left.in : link.isMutual;
        return [{
          entry: link.entry, group, others: [other], members,
          isOutgoing: isLeft ? left.out : link.isMutual || start === 'from',
          ...(isMutual ? { isMutual } : {}), ...(link.kind ? { kind: link.kind } : {}),
          ...(role ? { role } : {}), ...(begin ? { start: begin } : {}),
          ...(finish ? { end: finish } : {}),
          ...(isLeft && link.isMutual && !isMutual ? { isPartial: true } : {}),
          ...(isLeft ? {} : { isOnlyMembers: true }),
        }];
      })),
    findReached: (current, relation) => (byEnd.get(current) ?? [])
      .filter(({ entry }) => entry === relation)
      .flatMap((link) => listReached(link, current, link.from === current ? 'from' : 'to')),
    findReplaced: (relation) => {
      const link = getEndLinks(relation).find(({ entry }) => entry === relation);
      if (!link?.kind || !holds(link)) {
        return [];
      }
      const pairs = [[link.from, link.to], ...(link.isMutual ? [[link.to, link.from]] : [])];
      const found = pairs.flatMap(([a, b]) => {
        const own = listClaims(link, a!, b!).find(({ first, second }) => first === a && second === b)!;
        const rest = getNear(a!).filter((other) =>
          other !== link && other.kind === link.kind && holds(other))
          .flatMap((other) => listClaims(other, a!, b!))
          .filter((claim) => claim.covers && isCloser(own, claim, a!, b!));
        // Of several groups around each other, only the nearest one was still in force.
        return rest.filter((claim) => !rest.some((other) => isCloser(other, claim, a!, b!)));
      });
      return [...new Set(found.map(({ link: other }) => other.entry))];
    },
  };

  function getEndLinks(relation: IndexedEntry): readonly Link[] {
    const from = findEnds(index, relation)?.from[0];
    return from ? byEnd.get(from) ?? [] : [];
  }
}
