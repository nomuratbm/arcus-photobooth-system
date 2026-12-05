import {
  computeSmileRatio,
  distance2D,
  isFiniteNumber,
  isPlainObject,
  isValidBox,
  isValidPoint,
} from './computeSmileRatio.js';
import type {
  Face,
  FaceEvaluation,
  FaceUnusableReason,
  Point,
  SmileLandmarks,
  TurnedFaceResult,
} from './types.js';

/**
 * UNCALIBRATED PLACEHOLDER threshold for `noseOffset / eyeDistance`.
 *
 * No authoritative Euclidean `noseOffset / eyeDistance` threshold is defined in
 * `shared/contracts.md` yet (pending calibration on the sample photo set).
 * For reference, an upright sample face measures ~0.40–0.57 under full 2D
 * Euclidean distance from the eye midpoint to the nose tip.
 */
export const DEFAULT_TURNED_FACE_THRESHOLD = 0.75;

/**
 * Validates that a turned-face threshold is a finite number > 0.
 * Defaults to `DEFAULT_TURNED_FACE_THRESHOLD`.
 */
export function validateTurnedFaceThreshold(
  threshold: number = DEFAULT_TURNED_FACE_THRESHOLD
): number {
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
    throw new RangeError(
      `turnedFaceThreshold must be a finite number > 0 (received ${String(threshold)})`
    );
  }
  return threshold;
}

function invalidTurnedResult(
  threshold: number,
  reason: FaceUnusableReason
): TurnedFaceResult {
  return {
    valid: false,
    eyeMidpoint: null,
    eyeDistance: null,
    noseOffset: null,
    turnedFaceRatio: null,
    isTurnedTooFar: false,
    isUsable: false,
    unusableReason: reason,
    threshold,
  };
}

function classifyInvalidEyeOrFace(face: unknown): FaceUnusableReason {
  if (isPlainObject(face) && isValidPoint(face.leftEye) && isValidPoint(face.rightEye)) {
    const eyeDist = distance2D(face.leftEye, face.rightEye);
    if (!Number.isFinite(eyeDist) || eyeDist <= 0) {
      return 'zero_eye_distance';
    }
  }
  return 'invalid_face_geometry';
}

/**
 * Checks whether a face is turned too far using rotation-invariant 2D Euclidean
 * geometry:
 * - `M = ((Lx + Rx) / 2, (Ly + Ry) / 2)`
 * - `eyeDistance = sqrt((Rx - Lx)^2 + (Ry - Ly)^2)`
 * - `noseOffset = sqrt((Nx - Mx)^2 + (Ny - My)^2)`
 * - `turnedFaceRatio = noseOffset / eyeDistance`
 *
 * Faces with `turnedFaceRatio > threshold` are marked `isTurnedTooFar: true` and
 * `isUsable: false` with `unusableReason: 'face_turned_too_far'`.
 */
export function checkTurnedFace(
  face: Pick<Face, 'leftEye' | 'rightEye' | 'nose'> &
    Partial<Pick<Face, 'box' | 'confidence'>>,
  threshold: number = DEFAULT_TURNED_FACE_THRESHOLD
): TurnedFaceResult {
  const maxRatio = validateTurnedFaceThreshold(threshold);

  if (!isPlainObject(face)) {
    return invalidTurnedResult(maxRatio, 'invalid_face_geometry');
  }

  if (face.box !== undefined && !isValidBox(face.box)) {
    return invalidTurnedResult(maxRatio, 'invalid_face_geometry');
  }

  if (
    face.confidence !== undefined &&
    (!isFiniteNumber(face.confidence) || face.confidence < 0)
  ) {
    return invalidTurnedResult(maxRatio, 'invalid_face_geometry');
  }

  if (
    !isValidPoint(face.leftEye) ||
    !isValidPoint(face.rightEye) ||
    !isValidPoint(face.nose)
  ) {
    return invalidTurnedResult(maxRatio, classifyInvalidEyeOrFace(face));
  }

  const eyeDistance = distance2D(face.leftEye, face.rightEye);
  if (!Number.isFinite(eyeDistance) || eyeDistance <= 0) {
    return invalidTurnedResult(maxRatio, 'zero_eye_distance');
  }

  const eyeMidpoint: Point = {
    x: (face.leftEye.x + face.rightEye.x) / 2,
    y: (face.leftEye.y + face.rightEye.y) / 2,
  };

  const noseOffset = distance2D(eyeMidpoint, face.nose);
  if (!Number.isFinite(noseOffset)) {
    return invalidTurnedResult(maxRatio, 'invalid_face_geometry');
  }

  const turnedFaceRatio = noseOffset / eyeDistance;
  if (!Number.isFinite(turnedFaceRatio)) {
    return invalidTurnedResult(maxRatio, 'invalid_face_geometry');
  }

  const isTurnedTooFar = turnedFaceRatio > maxRatio;
  if (isTurnedTooFar) {
    return {
      valid: true,
      eyeMidpoint,
      eyeDistance,
      noseOffset,
      turnedFaceRatio,
      isTurnedTooFar: true,
      isUsable: false,
      unusableReason: 'face_turned_too_far',
      threshold: maxRatio,
    };
  }

  return {
    valid: true,
    eyeMidpoint,
    eyeDistance,
    noseOffset,
    turnedFaceRatio,
    isTurnedTooFar: false,
    isUsable: true,
    threshold: maxRatio,
  };
}

/**
 * Convenience predicate returning `true` iff the face has valid landmarks and
 * exceeds the turned-face threshold.
 */
export function isFaceTurned(
  face: Pick<Face, 'leftEye' | 'rightEye' | 'nose'> &
    Partial<Pick<Face, 'box' | 'confidence'>>,
  threshold: number = DEFAULT_TURNED_FACE_THRESHOLD
): boolean {
  const result = checkTurnedFace(face, threshold);
  return result.valid && result.isTurnedTooFar;
}

/**
 * Evaluates a single face's turned-face check and smile ratio together,
 * producing one unified usability result that Isaac's hints and `aggregateRatio`
 * can both consume without duplicating validation.
 */
export function evaluateFace(
  face: SmileLandmarks,
  threshold: number = DEFAULT_TURNED_FACE_THRESHOLD
): FaceEvaluation {
  const maxRatio = validateTurnedFaceThreshold(threshold);
  const turnedFace = checkTurnedFace(
    face as Pick<Face, 'leftEye' | 'rightEye' | 'nose'>,
    maxRatio
  );
  const smileRatio = computeSmileRatio(face);

  if (!turnedFace.valid || smileRatio === null) {
    const reason: FaceUnusableReason =
      !turnedFace.valid && turnedFace.unusableReason
        ? turnedFace.unusableReason
        : 'invalid_face_geometry';

    return {
      face: face as Face,
      valid: false,
      isUsable: false,
      smileRatio: null,
      turnedFace,
      unusableReason: reason,
    };
  }

  if (turnedFace.isTurnedTooFar) {
    return {
      face: face as Face,
      valid: true,
      isUsable: false,
      smileRatio,
      turnedFace,
      unusableReason: 'face_turned_too_far',
    };
  }

  return {
    face: face as Face,
    valid: true,
    isUsable: true,
    smileRatio,
    turnedFace,
  };
}

/**
 * Evaluates multiple faces independently so one invalid or turned face never
 * corrupts sibling face evaluations.
 */
export function evaluateFaces(
  faces: readonly SmileLandmarks[],
  threshold: number = DEFAULT_TURNED_FACE_THRESHOLD
): FaceEvaluation[] {
  const maxRatio = validateTurnedFaceThreshold(threshold);
  if (!Array.isArray(faces)) {
    return [];
  }
  return faces.map((face) => evaluateFace(face, maxRatio));
}
