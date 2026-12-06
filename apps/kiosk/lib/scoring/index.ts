// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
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
} from './types';

export { computeSmileRatio, distance2D } from './computeSmileRatio';
export {
  DEFAULT_TURNED_FACE_THRESHOLD,
  checkTurnedFace,
  evaluateFace,
  evaluateFaces,
  isFaceTurned,
  validateTurnedFaceThreshold,
} from './turnedFace';
export { aggregateRatio } from './aggregateRatio';

export {
  SCORING_CONFIG,
  SMILE_THRESHOLD,
  validateScoringConfig,
  validateSmileThreshold,
} from './config';

export { verdictFor } from './verdictFor';
