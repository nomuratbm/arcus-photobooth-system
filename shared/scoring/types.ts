/** Final photobooth classification derived from the smile ratio. */
export type Verdict = 'nice' | 'naughty';

/** Shared configuration governing the smile verdict threshold. */
export interface ScoringConfig {
  /** Minimum dimensionless smile ratio (`mouthWidth / eyeDistance`) required for `'nice'`. */
  smileThreshold: number;
}
