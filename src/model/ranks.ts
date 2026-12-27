import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

export const MAX_RANK_LENGTH = 64;

export interface RankedNode {
  rank: string;
  id: string;
}

/** Sibling order: rank ascending, node id as the deterministic tie-break for duplicate ranks. */
export function compareSiblings(a: RankedNode, b: RankedNode): number {
  if (a.rank < b.rank) return -1;
  if (a.rank > b.rank) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Rank between two sibling ranks. If concurrent inserts produced duplicate ranks
 * (prev >= next) the key is placed after prev; callers that need a clean gap rebalance.
 */
export function rankBetween(prev: string | null, next: string | null): string {
  if (prev !== null && next !== null && prev >= next) return generateKeyBetween(prev, null);
  return generateKeyBetween(prev, next);
}

export function ranksBetween(prev: string | null, next: string | null, count: number): string[] {
  if (count <= 0) return [];
  if (prev !== null && next !== null && prev >= next) return generateNKeysBetween(prev, null, count);
  return generateNKeysBetween(prev, next, count);
}
