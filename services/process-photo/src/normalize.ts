import sharp, { type Metadata } from 'sharp';
import { getConfig } from './config.js';
import { readRawPhotoFromS3 } from './s3.js';
import {
  ProcessingError,
  type Face,
  type FaceAnalysis,
  type FaceBox,
  type NormalizedPhotoResult,
  type Point,
} from './types.js';

export const ALLOWED_INPUT_FORMATS = new Set<string>(['jpeg', 'png', 'webp']);

const LANDMARK_KEYS = [
  'leftEye',
  'rightEye',
  'nose',
  'mouthLeft',
  'mouthRight',
] as const;

export interface ReadAndNormalizeInput {
  /** S3 bucket containing `raw/{photoId}.jpg`. Falls back to `BUCKET_NAME` when omitted. */
  bucket?: string;
  /** Lowercase UUID v4 photo identifier. */
  photoId: string;
  /** Face analysis coordinates stored for the uploaded still. */
  analysis: FaceAnalysis;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function validatePoint(value: unknown, faceIndex: number, fieldName: string): Point {
  if (!isPlainObject(value) || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Face at index ${faceIndex} has missing or non-finite landmark "${fieldName}".`,
      'normalize'
    );
  }
  return { x: value.x, y: value.y };
}

function validateBox(value: unknown, faceIndex: number): FaceBox {
  if (!isPlainObject(value)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Face at index ${faceIndex} is missing a valid bounding box.`,
      'normalize'
    );
  }

  const { x, y, width, height } = value;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isPositiveFinite(width) ||
    !isPositiveFinite(height)
  ) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Face at index ${faceIndex} has invalid bounding box dimensions or coordinates.`,
      'normalize'
    );
  }

  return { x, y, width, height };
}

function validateFace(face: unknown, faceIndex: number): Face {
  if (!isPlainObject(face)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Face at index ${faceIndex} must be an object.`,
      'normalize'
    );
  }

  if (face.confidence !== undefined && (!isFiniteNumber(face.confidence) || face.confidence < 0)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Face at index ${faceIndex} has invalid confidence.`,
      'normalize'
    );
  }

  validateBox(face.box, faceIndex);

  for (const key of LANDMARK_KEYS) {
    validatePoint(face[key], faceIndex, key);
  }

  return face as unknown as Face;
}

/**
 * Validates that the face analysis structure, dimensions, and all face landmarks are well-formed.
 */
export function validateFaceAnalysis(analysis: FaceAnalysis): void {
  if (!isPlainObject(analysis)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      'Analysis payload is missing or invalid.',
      'normalize'
    );
  }

  if (!isPositiveFinite(analysis.width) || !isPositiveFinite(analysis.height)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Invalid analysis dimensions (${String(analysis.width)}x${String(analysis.height)}).`,
      'normalize'
    );
  }

  if (
    analysis.smileRatio !== undefined &&
    (!isFiniteNumber(analysis.smileRatio) || analysis.smileRatio < 0)
  ) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Invalid analysis smileRatio (${String(analysis.smileRatio)}).`,
      'normalize'
    );
  }

  if (!Array.isArray(analysis.faces)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      'Analysis payload is missing a faces array.',
      'normalize'
    );
  }

  for (let i = 0; i < analysis.faces.length; i++) {
    validateFace(analysis.faces[i], i);
  }
}

function cloneOrScalePoint(point: Point, scaleX: number, scaleY: number, same: boolean): Point {
  return same ? { x: point.x, y: point.y } : { x: point.x * scaleX, y: point.y * scaleY };
}

/**
 * Scales face bounding boxes and facial landmarks from `(fromWidth, fromHeight)` to
 * `(toWidth, toHeight)` coordinate space. Preserves unrelated properties on each `Face`
 * and always returns cloned objects without mutating the input array.
 *
 * When dimensions match (`fromWidth === toWidth && fromHeight === toHeight`), coordinates
 * are copied verbatim to avoid floating-point drift.
 */
export function scaleFaces(
  faces: readonly Face[],
  fromWidth: number,
  fromHeight: number,
  toWidth: number,
  toHeight: number
): Face[] {
  if (!isPositiveFinite(fromWidth) || !isPositiveFinite(fromHeight)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Invalid analysis dimensions (${String(fromWidth)}x${String(fromHeight)}) for landmark scaling.`,
      'normalize'
    );
  }

  if (!isPositiveFinite(toWidth) || !isPositiveFinite(toHeight)) {
    throw new ProcessingError(
      'INTERNAL',
      `Invalid target image dimensions (${String(toWidth)}x${String(toHeight)}) for landmark scaling.`,
      'normalize'
    );
  }

  if (!Array.isArray(faces)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      'Faces collection must be an array.',
      'normalize'
    );
  }

  const sameDimensions = fromWidth === toWidth && fromHeight === toHeight;
  const scaleX = sameDimensions ? 1 : toWidth / fromWidth;
  const scaleY = sameDimensions ? 1 : toHeight / fromHeight;

  return faces.map((rawFace, index) => {
    const face = validateFace(rawFace, index);
    return {
      ...face,
      box: sameDimensions
        ? { ...face.box }
        : {
            x: face.box.x * scaleX,
            y: face.box.y * scaleY,
            width: face.box.width * scaleX,
            height: face.box.height * scaleY,
          },
      leftEye: cloneOrScalePoint(face.leftEye, scaleX, scaleY, sameDimensions),
      rightEye: cloneOrScalePoint(face.rightEye, scaleX, scaleY, sameDimensions),
      nose: cloneOrScalePoint(face.nose, scaleX, scaleY, sameDimensions),
      mouthLeft: cloneOrScalePoint(face.mouthLeft, scaleX, scaleY, sameDimensions),
      mouthRight: cloneOrScalePoint(face.mouthRight, scaleX, scaleY, sameDimensions),
    };
  });
}


export async function normalizeRawPhoto(
  rawBuffer: Buffer,
  analysis: FaceAnalysis
): Promise<NormalizedPhotoResult> {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Raw photo buffer is empty or invalid.',
      'normalize'
    );
  }

  validateFaceAnalysis(analysis);

  let metadata: Metadata;
  try {
    metadata = await sharp(rawBuffer).metadata();
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProcessingError(
      'INTERNAL',
      `Failed to read raw image metadata: ${detail}`,
      'normalize',
      { cause: error }
    );
  }

  const inputFormat = metadata.format;
  if (!inputFormat || !ALLOWED_INPUT_FORMATS.has(inputFormat)) {
    throw new ProcessingError(
      'INTERNAL',
      `Unsupported image format: ${inputFormat ?? 'unknown'}`,
      'normalize'
    );
  }

  if (!isPositiveFinite(metadata.width) || !isPositiveFinite(metadata.height)) {
    throw new ProcessingError(
      'INTERNAL',
      `Raw image metadata has invalid dimensions (${String(metadata.width)}x${String(metadata.height)}).`,
      'normalize'
    );
  }

  if (
    metadata.orientation !== undefined &&
    (!Number.isInteger(metadata.orientation) || metadata.orientation < 1 || metadata.orientation > 8)
  ) {
    throw new ProcessingError(
      'INTERNAL',
      `Unsupported EXIF orientation value: ${String(metadata.orientation)}.`,
      'normalize'
    );
  }

  const needsOrientationTransform =
    metadata.orientation !== undefined && metadata.orientation !== 1;

  let normalizedBuffer: Buffer;
  let normalizedWidth: number;
  let normalizedHeight: number;

  try {
    if (needsOrientationTransform) {
      // Materialize upright pixels (lossless PNG avoids lossy JPEG recompression) and strip EXIF tag
      // so downstream Sharp `.rotate()` calls become idempotent no-ops.
      const oriented = await sharp(rawBuffer)
        .rotate()
        .png({ compressionLevel: 1 })
        .toBuffer({ resolveWithObject: true });
      normalizedBuffer = oriented.data;
      normalizedWidth = oriented.info.width;
      normalizedHeight = oriented.info.height;
    } else {
      // Decode raw pixels to verify the full bitstream is intact without recompressing the image.
      const decoded = await sharp(rawBuffer)
        .raw()
        .toBuffer({ resolveWithObject: true });
      normalizedBuffer = rawBuffer;
      normalizedWidth = decoded.info.width;
      normalizedHeight = decoded.info.height;
    }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProcessingError(
      'INTERNAL',
      `Failed to decode and auto-orient raw image: ${detail}`,
      'normalize',
      { cause: error }
    );
  }

  if (!isPositiveFinite(normalizedWidth) || !isPositiveFinite(normalizedHeight)) {
    throw new ProcessingError(
      'INTERNAL',
      `Normalized image has invalid dimensions (${String(normalizedWidth)}x${String(normalizedHeight)}).`,
      'normalize'
    );
  }

  const landmarksScaled =
    analysis.width !== normalizedWidth || analysis.height !== normalizedHeight;
  const scaleX = landmarksScaled ? normalizedWidth / analysis.width : 1;
  const scaleY = landmarksScaled ? normalizedHeight / analysis.height : 1;
  const faces = scaleFaces(
    analysis.faces,
    analysis.width,
    analysis.height,
    normalizedWidth,
    normalizedHeight
  );

  return {
    buffer: normalizedBuffer,
    width: normalizedWidth,
    height: normalizedHeight,
    inputFormat,
    orientation: metadata.orientation,
    faces,
    landmarksScaled,
    scaleX,
    scaleY,
  };
}

/**
 * Downloads `raw/{photoId}.jpg` from S3, auto-orients it via Sharp, and aligns
 * facial landmarks to the normalized pixel coordinate system.
 */
export async function readAndNormalizeRawPhoto(
  input: ReadAndNormalizeInput
): Promise<NormalizedPhotoResult> {
  validateFaceAnalysis(input.analysis);

  const bucket = input.bucket !== undefined ? input.bucket : getConfig().bucketName;
  if (typeof bucket !== 'string' || bucket.trim().length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Missing S3 bucket name for raw photo download.',
      's3-download'
    );
  }

  const rawBuffer = await readRawPhotoFromS3(bucket, input.photoId);
  return normalizeRawPhoto(rawBuffer, input.analysis);
}
