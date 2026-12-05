/**
 * Shared geometry types for smile scoring.
 *
 * Mirrors the canonical `Face` contract in `shared/contracts.md` and
 * `shared/hat-math/types.ts`: pixel coordinates with origin `(0, 0)` at
 * top-left (`+x` right, `+y` down), where left/right refer to left/right
 * as seen in the image.
 */

export interface Point {
  x: number;
  y: number;
}

/** Alias kept for compatibility with callers using `Point2D`. */
export type Point2D = Point;

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Alias kept for compatibility with callers using `BoundingBox`. */
export type BoundingBox = FaceBox;

export interface Face {
  box: FaceBox;
  /** Detector confidence, 0..1. */
  confidence: number;
  leftEye: Point;
  rightEye: Point;
  nose: Point;
  mouthLeft: Point;
  mouthRight: Point;
}

/**
 * Minimal landmark structure required by smile ratio calculation.
 * Every `Face` satisfies this interface, while landmark-only inputs are
 * also accepted without optional fields (`box`, `confidence`, `nose`).
 */
export type SmileLandmarks = Pick<
  Face,
  'leftEye' | 'rightEye' | 'mouthLeft' | 'mouthRight'
> &
  Partial<Pick<Face, 'box' | 'confidence' | 'nose'>>;

/** Standardized reason explaining why a face cannot be used for smile scoring. */
export type FaceUnusableReason =
  | 'face_turned_too_far'
  | 'zero_eye_distance'
  | 'invalid_face_geometry';

/** Turned-face geometry and usability result consumable by Isaac's hints and scoring. */
export interface TurnedFaceResult {
  /** True when eye and nose landmarks are valid and eye distance > 0. */
  valid: boolean;
  /** Midpoint between `leftEye` and `rightEye` in pixels, or `null` when invalid. */
  eyeMidpoint: Point | null;
  /** Euclidean distance between `leftEye` and `rightEye` in pixels, or `null` when invalid. */
  eyeDistance: number | null;
  /** Euclidean distance between `nose` and `eyeMidpoint` in pixels, or `null` when invalid. */
  noseOffset: number | null;
  /** Dimensionless ratio `noseOffset / eyeDistance`, or `null` when invalid. */
  turnedFaceRatio: number | null;
  /** True when `valid` is true and `turnedFaceRatio` exceeds `threshold`. */
  isTurnedTooFar: boolean;
  /** True when `valid` is true and the face is not turned too far. */
  isUsable: boolean;
  /** Populated when `isUsable` is false to identify the rejection cause. */
  unusableReason?: FaceUnusableReason;
  /** Threshold applied when classifying `isTurnedTooFar`. */
  threshold: number;
}

/** Combined per-face usability and smile-scoring evaluation preserving the original `Face`. */
export interface FaceEvaluation {
  face: Face;
  valid: boolean;
  isUsable: boolean;
  smileRatio: number | null;
  turnedFace: TurnedFaceResult;
  unusableReason?: FaceUnusableReason;
}
