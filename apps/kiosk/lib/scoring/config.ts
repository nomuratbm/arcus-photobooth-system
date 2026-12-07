// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import type { ScoringConfig } from './types';

/**
 * Single authoritative smile-verdict threshold configuration shared by the
 * kiosk frontend and the Presign Lambda.
 *
 * CALIBRATED 2026-12-07 against `assets/test/sample-set-1` (109 detected faces
 * across 15 guest sessions) using the bundled YuNet detector and the shared
 * scoring chain; see `docs/pr-evidence/smile-calibration/README.md` for the
 * measured distributions, the threshold sweep and the recorded failure modes.
 * 0.80 is the recall-favoring operating point: 60/61 labeled smiles score
 * `nice`, while 36/47 labeled neutral/non-smile faces still cross as `nice`
 * because mouth-corner spread alone cannot separate pouts, surprise opens and
 * closed-mouth smiles. Raising the threshold trades away smile recall without
 * fixing neutral rejection.
 */
export const SCORING_CONFIG: Readonly<ScoringConfig> = Object.freeze({
  // Calibrated on sample-set-1; see docs/pr-evidence/smile-calibration/.
  smileThreshold: 0.8,
});

/** Convenience reference to the single authoritative `SCORING_CONFIG.smileThreshold`. */
export const SMILE_THRESHOLD: number = SCORING_CONFIG.smileThreshold;

/**
 * Validates that a smile threshold is a finite number greater than 0.
 * Defaults to `SCORING_CONFIG.smileThreshold`.
 */
export function validateSmileThreshold(
  threshold: number = SCORING_CONFIG.smileThreshold,
): number {
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
    throw new RangeError(
      `smileThreshold must be a finite number > 0 (received ${String(threshold)})`,
    );
  }
  return threshold;
}

/**
 * Validates a full or partial `ScoringConfig`, filling omitted fields from
 * `SCORING_CONFIG` and throwing `RangeError` for invalid overrides.
 */
export function validateScoringConfig(
  config?: Partial<ScoringConfig>,
): ScoringConfig {
  if (config === undefined) {
    return { ...SCORING_CONFIG };
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new RangeError('ScoringConfig must be a plain object when provided.');
  }

  return {
    smileThreshold:
      config.smileThreshold === undefined
        ? SCORING_CONFIG.smileThreshold
        : validateSmileThreshold(config.smileThreshold),
  };
}
