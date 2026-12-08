// Public input geometry only. The expected staff pattern belongs in server-only auth.
export const PATTERN_TILES = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
export type PatternPoint = { x: number; y: number };

// Coordinates use the grid's 300 × 300 viewBox. Tiles are 72 × 72.
export function tileCenter(tile: number): PatternPoint {
  return { x: ((tile - 1) % 3) * 100 + 50, y: Math.floor((tile - 1) / 3) * 100 + 50 };
}

/** Find tiles crossed in travel order, including those skipped by sparse pointer events. */
export function crossedTiles(from: PatternPoint, to: PatternPoint): number[] {
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) return [];

  const hits: { tile: number; entry: number }[] = [];
  for (const tile of PATTERN_TILES) {
    const center = tileCenter(tile);
    let entry = 0;
    let exit = 1;
    for (const axis of ["x", "y"] as const) {
      const delta = to[axis] - from[axis];
      const min = center[axis] - 36;
      const max = center[axis] + 36;
      if (delta === 0) {
        if (from[axis] < min || from[axis] > max) exit = -1;
      } else {
        const a = (min - from[axis]) / delta;
        const b = (max - from[axis]) / delta;
        entry = Math.max(entry, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
      }
    }
    if (entry <= exit) hits.push({ tile, entry });
  }
  return hits.sort((a, b) => a.entry - b.entry).map(({ tile }) => tile);
}

export function appendPatternTiles(pattern: readonly number[], tiles: readonly number[]): number[] {
  const next = [...pattern];
  for (const tile of tiles) {
    if (Number.isInteger(tile) && tile >= 1 && tile <= 9 && !next.includes(tile)) {
      next.push(tile);
    }
  }
  return next;
}
