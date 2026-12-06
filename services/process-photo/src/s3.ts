import { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { ProcessingError, type Verdict } from './types.js';
import { parseRawShotKey, TerminalInputError, type S3SendClient } from '../../../shared/lib/index.js';

export const FINAL_CACHE_CONTROL = 'public, max-age=300';

export const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let s3ClientInstance: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client({});
  }
  return s3ClientInstance;
}

export function resetS3Client(): void {
  s3ClientInstance = null;
}

/**
 * Validates a lowercase UUID v4 photoId matching services/presign and services/ws-*.
 */
export function isValidPhotoId(photoId: string): boolean {
  if (typeof photoId !== 'string' || photoId.length !== 36) {
    return false;
  }
  if (photoId.includes('/') || photoId.includes('\\') || photoId.includes('..')) {
    return false;
  }
  return UUID_V4_RE.test(photoId);
}

/**
 * Builds the canonical v2 raw photo S3 key: raw/{photoId}.jpg.
 */
export function buildRawPhotoKey(photoId: string): string {
  if (!isValidPhotoId(photoId)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Invalid photoId "${String(photoId)}" for raw photo key.`,
      's3-download'
    );
  }
  return `raw/${photoId}.jpg`;
}

export interface ParsedRawPhotoKey {
  sessionId: string;
  index: number;
}

/**
 * Parses and validates an S3 key for a raw photobooth shot.
 * Expected pattern: raw/{sessionId}/{index}.jpg  (index = 1-based shot number)
 *
 * CRITICAL SAFETY CHECK: Keys starting with "final/" or "work/" or anything
 * outside "raw/" MUST return null to prevent recursive Lambda invocation loops.
 */
export function parseRawPhotoKey(key: string): ParsedRawPhotoKey | null {
  // Decode S3 event key (S3 replaces spaces with '+' and URI-encodes other characters)
  const decodedKey = decodeURIComponent(key.replace(/\+/g, '%20'));

  // Explicit safety check: never process our own outputs
  if (decodedKey.startsWith('final/') || decodedKey.startsWith('work/')) {
    return null;
  }

  // Must match raw/<sessionId>/<index>.jpg (case-insensitive extension)
  const match = decodedKey.match(/^raw\/([^/]+)\/(\d+)\.(jpe?g|png)$/i);
  if (!match) {
    return null;
  }

  const sessionId = match[1];
  const index = Number.parseInt(match[2], 10);

  if (!sessionId || sessionId.trim().length === 0) {
    return null;
  }
  if (!Number.isInteger(index) || index < 1) {
    return null;
  }

  return { sessionId, index };
}

/**
 * Builds the intermediate cutout key for one shot of a session.
 */
export function buildCutoutKey(sessionId: string, index: number): string {
  return `work/${sessionId}/${index}.png`;
}

/**
 * Builds the deterministic final destination S3 key `final/{photoId}.jpg`.
 */
export function buildFinalPhotoKey(photoId: string): string {
  return `final/${photoId}.jpg`;
}

async function readS3BodyBytes(
  body: unknown,
  bucket: string,
  key: string
): Promise<Buffer> {
  if (!body) {
    throw new ProcessingError(
      'INTERNAL',
      `S3 GetObject returned empty body for s3://${bucket}/${key}`,
      's3-download'
    );
  }

  const streamLike = body as { transformToByteArray?: () => Promise<Uint8Array> };
  let buffer: Buffer;

  if (typeof streamLike.transformToByteArray === 'function') {
    const byteArray = await streamLike.transformToByteArray();
    buffer = Buffer.from(byteArray);
  } else if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    buffer = Buffer.from(body);
  } else {
    throw new ProcessingError(
      'INTERNAL',
      `S3 GetObject returned unsupported response body for s3://${bucket}/${key}`,
      's3-download'
    );
  }

  if (buffer.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      `S3 object at s3://${bucket}/${key} is empty (0 bytes).`,
      's3-download'
    );
  }

  return buffer;
}

/**
 * Downloads a photo from S3 into memory as a non-empty Buffer.
 */
export async function readPhotoFromS3(bucket: string, key: string): Promise<Buffer> {
  if (typeof bucket !== 'string' || bucket.trim().length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Cannot download photo from S3: missing bucket name.',
      's3-download'
    );
  }

  if (typeof key !== 'string' || key.trim().length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Cannot download photo from S3: missing object key.',
      's3-download'
    );
  }

  const client = getS3Client();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
  });

  try {
    const response = await client.send(command);
    return await readS3BodyBytes(response?.Body, bucket, key);
  } catch (error: unknown) {
    if (error instanceof ProcessingError) {
      throw error;
    }

    const errAny = error as {
      name?: string;
      Code?: string;
      message?: string;
      $metadata?: { httpStatusCode?: number };
    };
    const isNotFound =
      errAny?.name === 'NoSuchKey' ||
      errAny?.Code === 'NoSuchKey' ||
      errAny?.name === 'NotFound' ||
      errAny?.$metadata?.httpStatusCode === 404;

    if (isNotFound) {
      throw new ProcessingError(
        'INTERNAL',
        `S3 object not found at s3://${bucket}/${key} (NoSuchKey).`,
        's3-download',
        { cause: error }
      );
    }

    const detail = errAny?.message || String(error);
    throw new ProcessingError(
      'INTERNAL',
      `Failed to download s3://${bucket}/${key}: ${detail}`,
      's3-download',
      { cause: error }
    );
  }
}

/**
 * Downloads the raw guest photo for a session from `raw/{photoId}.jpg`.
 */
export async function readRawPhotoFromS3(
  bucket: string,
  photoId: string
): Promise<Buffer> {
  const key = buildRawPhotoKey(photoId);
  return readPhotoFromS3(bucket, key);
}

/**
 * Uploads a transparent background-removed cutout for one shot to work/.
 * These are intermediates consumed by the finalize step; they never trigger
 * the Lambda because the S3 notification filter only matches raw/.
 */
export async function writeCutoutToS3(
  bucket: string,
  sessionId: string,
  index: number,
  imageBuffer: Buffer
): Promise<string> {
  const client = getS3Client();
  const key = buildCutoutKey(sessionId, index);

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: imageBuffer,
    ContentType: 'image/png',
  });

  await client.send(command);
  return key;
}

/** Strict indexed reader shared by the real and development processors. */
export async function readSessionRawPhoto(bucket: string, key: string, client?: S3SendClient): Promise<Buffer> {
  if (!bucket.trim() || parseRawShotKey(key)?.key !== key) {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Invalid raw capture location');
  }
  const response = await (client ?? getS3Client()).send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!response.Body) throw new Error('S3 returned no capture body');
  const bytes = Buffer.isBuffer(response.Body) || response.Body instanceof Uint8Array
    ? Buffer.from(response.Body) : Buffer.from(await response.Body.transformToByteArray());
  if (bytes.length === 0) throw new TerminalInputError('INVALID_ANALYSIS', 'Capture JPEG is empty');
  return bytes;
}

export interface SaveFinalJpegInput {
  bucket: string;
  photoId: string;
  jpegBuffer: Buffer;
  verdict: Verdict;
}

/**
 * Validates inputs and uploads the final encoded JPEG to `final/{photoId}.jpg`
 * with `ContentType: image/jpeg`, `CacheControl`, and `Metadata: { verdict }`.
 * Create-only writes prevent late workers from replacing an already written result.
 * Recovery after 412 verifies existing session metadata through HEAD (requires final/* GetObject).
 */
export async function saveFinalJpegToS3({
  bucket,
  photoId,
  jpegBuffer,
  verdict,
}: SaveFinalJpegInput, injectedClient?: S3SendClient): Promise<string> {
  if (typeof bucket !== 'string' || bucket.trim().length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Cannot upload final JPEG: missing S3 bucket name.',
      's3-upload'
    );
  }

  if (!isValidPhotoId(photoId)) {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Cannot upload final JPEG: invalid photoId "${String(photoId)}".`,
      's3-upload'
    );
  }

  if (!Buffer.isBuffer(jpegBuffer) || jpegBuffer.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      `Cannot upload final JPEG: empty or invalid JPEG buffer for photoId "${photoId}".`,
      's3-upload'
    );
  }

  if (verdict !== 'nice' && verdict !== 'naughty') {
    throw new ProcessingError(
      'INVALID_ANALYSIS',
      `Cannot upload final JPEG: invalid verdict "${String(verdict)}" for photoId "${photoId}".`,
      's3-upload'
    );
  }

  const client = injectedClient ?? getS3Client();
  const key = buildFinalPhotoKey(photoId);

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: jpegBuffer,
    IfNoneMatch: '*',
    ContentType: 'image/jpeg',
    CacheControl: FINAL_CACHE_CONTROL,
    Metadata: { verdict, photoid: photoId, schemaversion: '2' },
  });

  try {
    await client.send(command);
    return key;
  } catch (error: unknown) {
    const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (failure?.name === 'PreconditionFailed' || failure?.$metadata?.httpStatusCode === 412) {
      const existing = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      if (existing.Metadata?.photoid === photoId && existing.Metadata?.schemaversion === '2'
        && existing.Metadata?.verdict === verdict && existing.ContentType === 'image/jpeg'
        && existing.CacheControl === FINAL_CACHE_CONTROL && existing.ContentLength > 0) return key;
      throw new ProcessingError('INTERNAL', 'Existing final object does not match this session', 's3-upload');
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProcessingError(
      'INTERNAL',
      `Failed to upload final photo to s3://${bucket}/${key}: ${detail}`,
      's3-upload',
      { cause: error }
    );
  }
}

/**
 * Uploads the finished photo to `final/{photoId}.jpg` with `ContentType: image/jpeg`
 * and `CacheControl`. When `verdict` is provided (v2 flow), enforces UUID v4 `photoId`
 * and attaches `Metadata: { verdict }`; legacy 3-argument callers remain compatible.
 */
export async function writeFinalPhotoToS3(
  bucket: string,
  photoId: string,
  imageBuffer: Buffer,
  verdict?: Verdict
): Promise<string> {
  if (verdict !== undefined) {
    return saveFinalJpegToS3({
      bucket,
      photoId,
      jpegBuffer: imageBuffer,
      verdict,
    });
  }

  if (typeof bucket !== 'string' || bucket.trim().length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      'Cannot upload final photo: missing S3 bucket name.',
      's3-upload'
    );
  }

  if (typeof photoId !== 'string' || photoId.trim().length === 0 || photoId.includes('/') || photoId.includes('\\') || photoId.includes('..')) {
    throw new ProcessingError(
      'INTERNAL',
      `Cannot upload final photo: invalid id "${String(photoId)}".`,
      's3-upload'
    );
  }

  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new ProcessingError(
      'INTERNAL',
      `Cannot upload final photo: empty or invalid image buffer for "${photoId}".`,
      's3-upload'
    );
  }

  const client = getS3Client();
  const key = buildFinalPhotoKey(photoId);

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: imageBuffer,
    ContentType: 'image/jpeg',
    CacheControl: FINAL_CACHE_CONTROL,
  });

  try {
    await client.send(command);
    return key;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProcessingError(
      'INTERNAL',
      `Failed to upload final photo to s3://${bucket}/${key}: ${detail}`,
      's3-upload',
      { cause: error }
    );
  }
}
