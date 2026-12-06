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

/** Final photobooth classification derived from the smile ratio. */
export type Verdict = 'nice' | 'naughty';

/** Shared configuration governing the smile verdict threshold. */
export interface ScoringConfig {
  /** Minimum dimensionless smile ratio (`mouthWidth / eyeDistance`) required for `'nice'`. */
  smileThreshold: number;
}
