// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import { SCORING_CONFIG, validateScoringConfig, validateSmileThreshold } from './config';
import type { ScoringConfig, Verdict } from './types';

/**
 * Classifies a smile ratio as `'nice'` (`ratio >= threshold`) or `'naughty'`
 * (`ratio < threshold`) using the shared `SCORING_CONFIG` (or an optional
 * threshold/config override for testing and tuning).
 *
 * Returns `null` for missing (`null`/`undefined`), non-numeric, non-finite
 * (`NaN`, `±Infinity`), or negative ratios so invalid data is never mistaken
 * for a valid `'naughty'` verdict.
 */
export function verdictFor(
  ratio: number | null | undefined,
  configOrThreshold: number | Partial<ScoringConfig> = SCORING_CONFIG,
): Verdict | null {
  const threshold =
    typeof configOrThreshold === 'number'
      ? validateSmileThreshold(configOrThreshold)
      : validateScoringConfig(configOrThreshold).smileThreshold;

  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0) {
    return null;
  }

  return ratio >= threshold ? 'nice' : 'naughty';
}
