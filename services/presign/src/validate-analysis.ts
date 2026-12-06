import {
  isVerdict,
  type Face,
  type FaceAnalysis,
  type FaceBox,
  type Point,
  type Verdict,
} from "../../../shared/lib/types.js";
import { evaluateFace, verdictFor } from "../../../shared/scoring/index.js";

export const MAX_FACES = 20;
export const MAX_IMAGE_DIMENSION = 16384;
export const MAX_IMAGE_PIXELS = 32_000_000;
export const MIN_SMILE_RATIO = 0;
export const MAX_SMILE_RATIO = 5;
export const MAX_BOX_SCALE = 1.5;
export const MAX_BOX_OVERHANG_RATIO = 0.5;

export interface ImageBounds {
  readonly width: number;
  readonly height: number;
}

export type ValidationResult =
  | { ok: true; analysis: FaceAnalysis; verdict: Verdict }
  | { ok: false; code: "NO_FACE" | "INVALID_ANALYSIS"; message: string };

export interface ValidateAnalysisOptions {
  verdictFn?: (ratio: number) => Verdict | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function invalid(message: string): ValidationResult {
  return { ok: false, code: "INVALID_ANALYSIS", message };
}

function parsePoint(
  raw: unknown,
  bounds: ImageBounds,
  label: string,
): { ok: true; point: Point } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: `${label} must be an object` };
  }
  const { x, y } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
    return { ok: false, message: `${label} coordinates must be finite numbers` };
  }
  if (x < 0 || x > bounds.width || y < 0 || y > bounds.height) {
    return { ok: false, message: `${label} coordinates out of image bounds` };
  }
  return {
    ok: true,
    point: {
      x: normalizeZero(x),
      y: normalizeZero(y),
    },
  };
}

function parseBox(
  raw: unknown,
  bounds: ImageBounds,
  faceIndex: number,
): { ok: true; box: FaceBox } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: `faces[${faceIndex}].box must be an object` };
  }
  const { x, y, width, height } = raw;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return {
      ok: false,
      message: `faces[${faceIndex}].box fields must be finite numbers`,
    };
  }
  if (width <= 0 || height <= 0) {
    return {
      ok: false,
      message: `faces[${faceIndex}].box width and height must be positive`,
    };
  }
  if (
    width > bounds.width * MAX_BOX_SCALE ||
    height > bounds.height * MAX_BOX_SCALE
  ) {
    return {
      ok: false,
      message: `faces[${faceIndex}].box dimensions exceed maximum scale`,
    };
  }
  if (
    x < -bounds.width * MAX_BOX_OVERHANG_RATIO ||
    y < -bounds.height * MAX_BOX_OVERHANG_RATIO ||
    x + width > bounds.width * (1 + MAX_BOX_OVERHANG_RATIO) ||
    y + height > bounds.height * (1 + MAX_BOX_OVERHANG_RATIO)
  ) {
    return {
      ok: false,
      message: `faces[${faceIndex}].box exceeds allowed overhang`,
    };
  }
  if (
    !(x < bounds.width && y < bounds.height && x + width > 0 && y + height > 0)
  ) {
    return {
      ok: false,
      message: `faces[${faceIndex}].box must intersect the image`,
    };
  }
  return {
    ok: true,
    box: {
      x: normalizeZero(x),
      y: normalizeZero(y),
      width,
      height,
    },
  };
}

function parseFace(
  raw: unknown,
  bounds: ImageBounds,
  index: number,
): { ok: true; face: Face } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: `faces[${index}] must be an object` };
  }

  const { confidence } = raw;
  if (!isFiniteNumber(confidence) || confidence < 0 || confidence > 1) {
    return {
      ok: false,
      message: `faces[${index}].confidence must be a finite number in [0, 1]`,
    };
  }

  const boxResult = parseBox(raw.box, bounds, index);
  if (!boxResult.ok) {
    return boxResult;
  }

  const leftEyeResult = parsePoint(
    raw.leftEye,
    bounds,
    `faces[${index}].leftEye`,
  );
  if (!leftEyeResult.ok) {
    return leftEyeResult;
  }

  const rightEyeResult = parsePoint(
    raw.rightEye,
    bounds,
    `faces[${index}].rightEye`,
  );
  if (!rightEyeResult.ok) {
    return rightEyeResult;
  }

  if (
    leftEyeResult.point.x === rightEyeResult.point.x &&
    leftEyeResult.point.y === rightEyeResult.point.y
  ) {
    return {
      ok: false,
      message: `faces[${index}] eyes must have non-zero distance`,
    };
  }

  const noseResult = parsePoint(raw.nose, bounds, `faces[${index}].nose`);
  if (!noseResult.ok) {
    return noseResult;
  }

  const mouthLeftResult = parsePoint(
    raw.mouthLeft,
    bounds,
    `faces[${index}].mouthLeft`,
  );
  if (!mouthLeftResult.ok) {
    return mouthLeftResult;
  }

  const mouthRightResult = parsePoint(
    raw.mouthRight,
    bounds,
    `faces[${index}].mouthRight`,
  );
  if (!mouthRightResult.ok) {
    return mouthRightResult;
  }

  return {
    ok: true,
    face: {
      box: boxResult.box,
      confidence: normalizeZero(confidence),
      leftEye: leftEyeResult.point,
      rightEye: rightEyeResult.point,
      nose: noseResult.point,
      mouthLeft: mouthLeftResult.point,
      mouthRight: mouthRightResult.point,
    },
  };
}

export function validateAnalysis(
  raw: unknown,
  options?: ValidateAnalysisOptions,
): ValidationResult {
  if (!isPlainObject(raw)) {
    return invalid("Analysis must be an object");
  }

  const { width, height, faces, smileRatio } = raw;

  if (
    typeof width !== "number" ||
    !Number.isInteger(width) ||
    width < 1 ||
    width > MAX_IMAGE_DIMENSION
  ) {
    return invalid(
      `Analysis width must be an integer between 1 and ${MAX_IMAGE_DIMENSION}`,
    );
  }

  if (
    typeof height !== "number" ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > MAX_IMAGE_DIMENSION
  ) {
    return invalid(
      `Analysis height must be an integer between 1 and ${MAX_IMAGE_DIMENSION}`,
    );
  }

  if (width * height > MAX_IMAGE_PIXELS) {
    return invalid(`Analysis cannot exceed ${MAX_IMAGE_PIXELS} pixels`);
  }

  if (!Array.isArray(faces)) {
    return invalid("Analysis faces must be an array");
  }

  if (faces.length === 0) {
    return {
      ok: false,
      code: "NO_FACE",
      message: "Analysis must contain at least one face",
    };
  }

  if (faces.length > MAX_FACES) {
    return invalid(`Analysis cannot contain more than ${MAX_FACES} faces`);
  }

  const bounds: ImageBounds = { width, height };
  const normalizedFaces: Face[] = [];
  for (let i = 0; i < faces.length; i++) {
    const faceResult = parseFace(faces[i], bounds, i);
    if (!faceResult.ok) {
      return invalid(faceResult.message);
    }
    normalizedFaces.push(faceResult.face);
  }

  if (
    !isFiniteNumber(smileRatio) ||
    smileRatio < MIN_SMILE_RATIO ||
    smileRatio > MAX_SMILE_RATIO
  ) {
    return invalid(
      `Analysis smileRatio must be a finite number in [${MIN_SMILE_RATIO}, ${MAX_SMILE_RATIO}]`,
    );
  }

  if (!normalizedFaces.some((face) => evaluateFace(face).isUsable)) {
    return invalid("Analysis must contain at least one pose-usable face");
  }

  const deriveVerdict = options?.verdictFn ?? verdictFor;
  const verdict = deriveVerdict(smileRatio);
  if (!isVerdict(verdict)) {
    return invalid("Unable to derive verdict from smileRatio");
  }

  return {
    ok: true,
    analysis: {
      width,
      height,
      smileRatio: normalizeZero(smileRatio),
      faces: normalizedFaces,
    },
    verdict,
  };
}
