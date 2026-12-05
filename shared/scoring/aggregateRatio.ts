import { evaluateFace, validateTurnedFaceThreshold } from './turnedFace.js';
import type { SmileLandmarks } from './types.js';

/**
 * Combines the smile ratios of multiple faces using the arithmetic mean across
 * all usable faces (`sum(usableFaceRatios) / numberOfUsableFaces`).
 *
 * Invalid faces and faces turned past `turnedFaceThreshold` are excluded from
 * both numerator and denominator rather than counted as `0`. Returns `null` for
 * empty inputs or when no usable faces exist.
 */
export function aggregateRatio(
  faces: readonly SmileLandmarks[],
  turnedFaceThreshold?: number
): number | null {
  const threshold = validateTurnedFaceThreshold(turnedFaceThreshold);

  if (!Array.isArray(faces) || faces.length === 0) {
    return null;
  }

  let sum = 0;
  let count = 0;

  for (const face of faces) {
    const evaluation = evaluateFace(face, threshold);
    if (
      !evaluation.isUsable ||
      evaluation.smileRatio === null ||
      !Number.isFinite(evaluation.smileRatio)
    ) {
      continue;
    }
    sum += evaluation.smileRatio;
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  const mean = sum / count;
  return Number.isFinite(mean) ? mean : null;
}
