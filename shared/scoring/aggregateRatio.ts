import { computeSmileRatio } from './computeSmileRatio.js';
import type { SmileLandmarks } from './types.js';

/**
 * Combines the smile ratios of multiple faces using the arithmetic mean across
 * all usable faces (`sum(usableFaceRatios) / numberOfUsableFaces`).
 *
 * Invalid or unusable faces are excluded from both numerator and denominator
 * rather than counted as `0`. Returns `null` for empty inputs or when no usable
 * faces exist.
 */
export function aggregateRatio(faces: readonly SmileLandmarks[]): number | null {
  if (!Array.isArray(faces) || faces.length === 0) {
    return null;
  }

  let sum = 0;
  let count = 0;

  for (const face of faces) {
    const ratio = computeSmileRatio(face);
    if (ratio === null || !Number.isFinite(ratio)) {
      continue;
    }
    sum += ratio;
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  const mean = sum / count;
  return Number.isFinite(mean) ? mean : null;
}
