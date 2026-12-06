// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import { evaluateFace, validateTurnedFaceThreshold } from './turnedFace';
import type { PoseLandmarks } from './types';

/**
 * Combines the smile ratios of multiple faces using the arithmetic mean across
 * all usable faces (`sum(usableFaceRatios) / numberOfUsableFaces`).
 *
 * Invalid faces and faces turned past `turnedFaceThreshold` are excluded from
 * both numerator and denominator rather than counted as `0`. Returns `null` for
 * empty inputs or when no usable faces exist.
 *
 * Requires a nose landmark for pose filtering. Use `computeSmileRatio` when
 * only the four eye/mouth landmarks are available; it does not assess pose.
 */
export function aggregateRatio(
  faces: readonly PoseLandmarks[],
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
