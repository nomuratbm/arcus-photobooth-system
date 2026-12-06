import type { Verdict } from "../../../shared/lib/types.js";

export type { Verdict };

export interface ScoringConfig {
  smileThreshold: number;
}

export const SCORING_CONFIG: Readonly<ScoringConfig> = Object.freeze({
  smileThreshold: 0.72,
});

export const SMILE_THRESHOLD: number = SCORING_CONFIG.smileThreshold;

export function validateSmileThreshold(
  threshold: number = SCORING_CONFIG.smileThreshold,
): number {
  if (
    typeof threshold !== "number" ||
    !Number.isFinite(threshold) ||
    threshold <= 0
  ) {
    throw new RangeError(
      `smileThreshold must be a finite number > 0 (received ${String(threshold)})`,
    );
  }
  return threshold;
}

export function validateScoringConfig(
  config?: Partial<ScoringConfig>,
): ScoringConfig {
  if (config === undefined) {
    return { ...SCORING_CONFIG };
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new RangeError("ScoringConfig must be a plain object when provided.");
  }

  return {
    smileThreshold:
      config.smileThreshold === undefined
        ? SCORING_CONFIG.smileThreshold
        : validateSmileThreshold(config.smileThreshold),
  };
}

export function verdictFor(
  ratio: number | null | undefined,
  configOrThreshold: number | Partial<ScoringConfig> = SCORING_CONFIG,
): Verdict | null {
  const threshold =
    typeof configOrThreshold === "number"
      ? validateSmileThreshold(configOrThreshold)
      : validateScoringConfig(configOrThreshold).smileThreshold;

  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0) {
    return null;
  }

  return ratio >= threshold ? "nice" : "naughty";
}
