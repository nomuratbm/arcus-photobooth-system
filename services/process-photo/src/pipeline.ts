import sharp from 'sharp';
import type { Face } from '../../../shared/hat-math/index.js';
import {
  applyFrame as composeApplyFrame,
  applyHats as composeApplyHats,
  isComposeError,
  loadComposeAssets,
  type ApplyFrameOptions,
  type ApplyHatsOptions,
  type ComposeAssets,
  type Verdict,
  type VerdictFrames,
} from './compose/index.js';
import {
  ProcessingError,
  type EncodedJpegResult,
  type PipelineInput,
  type PipelineResult,
  type PipelineRunner,
} from './types.js';
import { getConfig } from './config.js';
import { saveFinalJpegToS3 } from './s3.js';

/** Matches the JPEG quality setting in `src/compose/index.ts` and `src/composite.ts`. */
export const DEFAULT_JPEG_QUALITY = 90;

export type LoadAssetsFn = (bucket: string, eventId: string) => Promise<ComposeAssets>;
export type ApplyHatsFn = (
  image: Buffer,
  faces: Face[],
  hat: Buffer,
  options?: ApplyHatsOptions
) => Promise<Buffer>;
export type ApplyFrameFn = (
  image: Buffer,
  verdict: Verdict,
  frames: VerdictFrames,
  options?: ApplyFrameOptions
) => Promise<Buffer>;
export type EncodeJpegFn = (
  buffer: Buffer,
  quality?: number
) => Promise<EncodedJpegResult>;
export type WriteFinalPhotoFn = (
  bucket: string,
  photoId: string,
  jpegBuffer: Buffer,
  verdict: Verdict
) => Promise<string>;

export interface PipelineDependencies {
  loadAssets?: LoadAssetsFn;
  applyHats?: ApplyHatsFn;
  applyFrame?: ApplyFrameFn;
  encodeJpeg?: EncodeJpegFn;
  writeFinalPhoto?: WriteFinalPhotoFn;
  jpegQuality?: number;
}

function wrapStageError(error: unknown, stage: string): ProcessingError {
  if (error instanceof ProcessingError) {
    return error;
  }
  if (isComposeError(error)) {
    return new ProcessingError(error.code, error.message, stage, { cause: error });
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new ProcessingError('INTERNAL', `${stage} failed: ${detail}`, stage, {
    cause: error,
  });
}

function validatePipelineInput(input: PipelineInput): {
  eventId: string;
  quality?: number;
} {
  if (!input || typeof input !== 'object') {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      'Pipeline input must be an object.',
      'pipeline-validate'
    );
  }

  if (!Buffer.isBuffer(input.image) || input.image.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Pipeline received an empty or invalid image buffer.',
      'pipeline-validate'
    );
  }

  if (!Array.isArray(input.faces)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      'Pipeline requires a faces array.',
      'pipeline-validate'
    );
  }

  if (input.faces.length === 0) {
    throw new ProcessingError(
      'NO_FACE',
      'Pipeline requires at least one detected face.',
      'pipeline-validate'
    );
  }

  for (let i = 0; i < input.faces.length; i++) {
    const face = input.faces[i];
    if (typeof face !== 'object' || face === null || Array.isArray(face)) {
      throw new ProcessingError(
        'INVALID_ANALYSIS',
        `Face at index ${i} must be an object.`,
        'pipeline-validate'
      );
    }
  }

  if (input.verdict !== 'nice' && input.verdict !== 'naughty') {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Invalid or missing verdict: "${String(input.verdict)}".`,
      'pipeline-validate'
    );
  }

  const eventId =
    typeof input.eventId === 'string' && input.eventId.trim().length > 0
      ? input.eventId.trim()
      : 'default';

  return { eventId, quality: input.jpegQuality };
}

/**
 * Encodes the final composited image buffer as a baseline/mozjpeg JPEG.
 */
export async function encodeFinalJpeg(
  buffer: Buffer,
  quality = DEFAULT_JPEG_QUALITY
): Promise<EncodedJpegResult> {
  const startTime = performance.now();

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Cannot encode an empty or invalid image buffer to JPEG.',
      'encode'
    );
  }

  if (typeof quality !== 'number' || !Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new ProcessingError(
      'INTERNAL',
      `Invalid JPEG quality (${String(quality)}); expected 1..100.`,
      'encode'
    );
  }

  try {
    const { data, info } = await sharp(buffer)
      .jpeg({ quality: Math.round(quality), mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

    if (!Buffer.isBuffer(data) || data.length === 0 || !info.width || !info.height) {
      throw new ProcessingError(
        'INTERNAL',
        `Encoded JPEG output is invalid (${info.width}x${info.height}, ${data?.length ?? 0} bytes).`,
        'encode'
      );
    }

    return {
      jpegBuffer: data,
      width: info.width,
      height: info.height,
      encodeMs: Math.max(0, performance.now() - startTime),
    };
  } catch (error: unknown) {
    throw wrapStageError(error, 'encode');
  }
}

/**
 * Builds the v2 photo processing pipeline orchestrator with injectable stages.
 *
 * Execution sequence:
 * 1. Validate image, faces, and verdict.
 * 2. Resolve compose assets (`input.assets` or `loadComposeAssets(bucket, eventId)`).
 * 3. `applyHats(image, faces, assets.hat)`
 * 4. `applyFrame(hattedImage, verdict, assets.frames)`
 * 5. `encodeFinalJpeg(framedImage, quality)`
 */
export function createPipeline(deps: PipelineDependencies = {}): PipelineRunner {
  const loadAssets = deps.loadAssets ?? loadComposeAssets;
  const runApplyHats = deps.applyHats ?? composeApplyHats;
  const runApplyFrame = deps.applyFrame ?? composeApplyFrame;
  const runEncodeJpeg = deps.encodeJpeg ?? encodeFinalJpeg;
  const runWriteFinalPhoto =
    deps.writeFinalPhoto ??
    ((bucket: string, photoId: string, jpegBuffer: Buffer, verdict: Verdict) =>
      saveFinalJpegToS3({ bucket, photoId, jpegBuffer, verdict }));
  const defaultQuality = deps.jpegQuality ?? DEFAULT_JPEG_QUALITY;

  return async function runPipeline(input: PipelineInput): Promise<PipelineResult> {
    const totalStart = performance.now();
    const { eventId, quality } = validatePipelineInput(input);

    // 1. Resolve hat and verdict-frame assets
    const assetsStart = performance.now();
    let assets: ComposeAssets;
    if (input.assets) {
      assets = input.assets;
    } else {
      if (typeof input.bucket !== 'string' || input.bucket.trim().length === 0) {
        throw new ProcessingError(
          'INTERNAL',
          'Pipeline requires pre-loaded assets or a valid S3 bucket name.',
          'assets'
        );
      }
      try {
        assets = await loadAssets(input.bucket, eventId);
      } catch (error: unknown) {
        throw wrapStageError(error, 'assets');
      }
    }
    const assetsMs = Math.max(0, performance.now() - assetsStart);

    // 2. Apply Santa hats to every face before applying the verdict frame
    const hatsStart = performance.now();
    let hattedBuffer: Buffer;
    try {
      hattedBuffer = await runApplyHats(input.image, [...input.faces], assets.hat);
    } catch (error: unknown) {
      throw wrapStageError(error, 'applyHats');
    }
    if (!Buffer.isBuffer(hattedBuffer) || hattedBuffer.length === 0) {
      throw new ProcessingError(
        'INTERNAL',
        'applyHats returned an empty or invalid image buffer.',
        'applyHats'
      );
    }
    const hatsMs = Math.max(0, performance.now() - hatsStart);

    // 3. Fit and overlay the verdict frame on top of the hatted image
    const frameStart = performance.now();
    let framedBuffer: Buffer;
    try {
      framedBuffer = await runApplyFrame(hattedBuffer, input.verdict, assets.frames);
    } catch (error: unknown) {
      throw wrapStageError(error, 'applyFrame');
    }
    if (!Buffer.isBuffer(framedBuffer) || framedBuffer.length === 0) {
      throw new ProcessingError(
        'INTERNAL',
        'applyFrame returned an empty or invalid image buffer.',
        'applyFrame'
      );
    }
    const frameMs = Math.max(0, performance.now() - frameStart);

    // 4. Encode final JPEG after both image compositing stages complete
    const encoded = await runEncodeJpeg(framedBuffer, quality ?? defaultQuality);
    if (!Buffer.isBuffer(encoded.jpegBuffer) || encoded.jpegBuffer.length === 0) {
      throw new ProcessingError(
        'INTERNAL',
        'JPEG encoder returned an empty or invalid buffer.',
        'encode'
      );
    }

    // 5. Upload final/{photoId}.jpg with verdict metadata when photoId is provided
    let finalKey: string | undefined;
    let uploadMs = 0;
    if (input.photoId !== undefined) {
      const uploadStart = performance.now();
      const targetBucket =
        input.bucket !== undefined ? input.bucket : getConfig().bucketName;
      try {
        finalKey = await runWriteFinalPhoto(
          targetBucket,
          input.photoId,
          encoded.jpegBuffer,
          input.verdict
        );
      } catch (error: unknown) {
        throw wrapStageError(error, 's3-upload');
      }
      uploadMs = Math.max(0, performance.now() - uploadStart);
    }

    return {
      finalKey,
      jpegBuffer: encoded.jpegBuffer,
      verdict: input.verdict,
      width: encoded.width,
      height: encoded.height,
      outputBytes: encoded.jpegBuffer.length,
      timings: {
        assetsMs,
        hatsMs,
        frameMs,
        encodeMs: encoded.encodeMs,
        uploadMs,
        totalMs: Math.max(0, performance.now() - totalStart),
      },
    };
  };
}

const defaultPipeline = createPipeline();

/** Runs the default v2 photo processing pipeline (`applyHats` -> `applyFrame` -> JPEG). */
export async function processPhotoPipeline(
  input: PipelineInput
): Promise<PipelineResult> {
  return defaultPipeline(input);
}
