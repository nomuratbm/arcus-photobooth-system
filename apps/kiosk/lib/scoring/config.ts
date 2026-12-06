// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import type { ScoringConfig } from './types';

/**
 * Single authoritative smile-verdict threshold configuration shared by the
 * kiosk frontend and the Presign Lambda.
 *
 * UNCALIBRATED PLACEHOLDER: No calibrated production threshold exists in the
 * repository yet. Update this value once sample-photo calibration is complete;
 * no verdict calculation code needs to change.
 */
export const SCORING_CONFIG: Readonly<ScoringConfig> = Object.freeze({
  // Uncalibrated placeholder pending sample-set calibration.
  smileThreshold: 0.72,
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
