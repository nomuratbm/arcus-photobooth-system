/**
 * shared/scoring
 *
 * Pure TypeScript smile verdict determination and shared threshold configuration
 * for both the kiosk application and AWS Lambda services.
 */

export type { ScoringConfig, Verdict } from './types.js';

export {
  SCORING_CONFIG,
  SMILE_THRESHOLD,
  validateScoringConfig,
  validateSmileThreshold,
} from './config.js';

export { verdictFor } from './verdictFor.js';
