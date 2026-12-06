/**
 * shared/scoring
 *
 * Pure TypeScript smile-ratio scoring and multi-face aggregation shared by
 * the kiosk app and AWS Lambda services. Zero DOM, browser, or AWS dependencies.
 */

export type {
  BoundingBox,
  Face,
  FaceBox,
  Point,
  Point2D,
  SmileLandmarks,
  ScoringConfig,
  Verdict,
} from './types.js';

export { computeSmileRatio, distance2D } from './computeSmileRatio.js';
export { aggregateRatio } from './aggregateRatio.js';

export {
  SCORING_CONFIG,
  SMILE_THRESHOLD,
  validateScoringConfig,
  validateSmileThreshold,
} from './config.js';

export { verdictFor } from './verdictFor.js';
