// AUTO-GENERATED from shared/scoring — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import type { FaceBox, Point, SmileLandmarks } from './types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

export function isValidPoint(point: unknown): point is Point {
  return isPlainObject(point) && isFiniteNumber(point.x) && isFiniteNumber(point.y);
}

export function isValidBox(box: unknown): box is FaceBox {
  if (!isPlainObject(box)) {
    return false;
  }
  return (
    isFiniteNumber(box.x) &&
    isFiniteNumber(box.y) &&
    isPositiveFinite(box.width) &&
    isPositiveFinite(box.height)
  );
}

/**
 * Computes the Euclidean distance between two pixel coordinates:
 * `sqrt((b.x - a.x)^2 + (b.y - a.y)^2)`.
 */
export function distance2D(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Computes the smile score for a single face.
 *
 * Validates `box`, `confidence`, `nose`, the four eye/mouth landmarks, and a
 * positive `eyeDistance`. When `face.smileScore` is provided, validates it is
 * a finite number in `[0, 1]` and returns it; otherwise falls back to the
 * dimensionless `distance(mouthLeft, mouthRight) / distance(leftEye, rightEye)`
 * ratio for landmark-only callers.
 *
 * Returns `null` when the face structure, landmarks, or `smileScore` are
 * invalid, contain non-finite coordinates, or when `eyeDistance` is zero /
 * non-positive.
 */
export function computeSmileRatio(face: SmileLandmarks): number | null {
  if (!isPlainObject(face)) {
    return null;
  }

  if (face.box !== undefined && !isValidBox(face.box)) {
    return null;
  }

  if (
    face.confidence !== undefined &&
    (!isFiniteNumber(face.confidence) || face.confidence < 0)
  ) {
    return null;
  }

  if (face.nose !== undefined && !isValidPoint(face.nose)) {
    return null;
  }

  if (
    !isValidPoint(face.leftEye) ||
    !isValidPoint(face.rightEye) ||
    !isValidPoint(face.mouthLeft) ||
    !isValidPoint(face.mouthRight)
  ) {
    return null;
  }

  const eyeDistance = distance2D(face.leftEye, face.rightEye);
  if (!Number.isFinite(eyeDistance) || eyeDistance <= 0) {
    return null;
  }

  if (face.smileScore !== undefined) {
    if (!isFiniteNumber(face.smileScore) || face.smileScore < 0 || face.smileScore > 1) {
      return null;
    }
    return face.smileScore;
  }

  const mouthDistance = distance2D(face.mouthLeft, face.mouthRight);
  if (!Number.isFinite(mouthDistance)) {
    return null;
  }

  const ratio = mouthDistance / eyeDistance;
  return Number.isFinite(ratio) ? ratio : null;
}
