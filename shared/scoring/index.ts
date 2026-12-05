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
  SmileLandmarks,
  TurnedFaceResult,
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
