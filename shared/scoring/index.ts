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
  FaceEvaluation,
  FaceUnusableReason,
  Point,
  Point2D,
  PoseLandmarks,
  SmileLandmarks,
  TurnedFaceLandmarks,
  TurnedFaceResult,
  ScoringConfig,
  Verdict,
} from './types.js';

export { computeSmileRatio, distance2D } from './computeSmileRatio.js';
export {
  DEFAULT_TURNED_FACE_THRESHOLD,
  checkTurnedFace,
  evaluateFace,
  evaluateFaces,
  isFaceTurned,
  validateTurnedFaceThreshold,
} from './turnedFace.js';
export { aggregateRatio } from './aggregateRatio.js';

export {
  SCORING_CONFIG,
  SMILE_THRESHOLD,
  validateScoringConfig,
  validateSmileThreshold,
} from './config.js';

export { verdictFor } from './verdictFor.js';
