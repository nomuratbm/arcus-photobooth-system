import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ComposeError } from './errors.js';
import type { Verdict, VerdictFrames } from './apply-frame.js';

export interface ComposeAssets {
  hat: Buffer;
  frames: Required<VerdictFrames>;
}

export type GetObjectFn = (bucket: string, key: string) => Promise<Buffer>;

export const HAT_KEY = 'assets/hats/santa.png';
export const frameKey = (eventId: string, verdict: Verdict) =>
  `assets/frames/${eventId}/${verdict}.png`;

// Survives warm Lambda invocations. Stores promises so concurrent loads share one fetch.
const cache = new Map<string, Promise<Buffer>>();
let s3: S3Client | null = null;

const defaultGetObject: GetObjectFn = async (bucket, key) => {
  s3 ??= new S3Client({});
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!res.Body) throw new ComposeError('ASSET_MISSING', `Empty asset: ${key}`);
  return Buffer.from(await res.Body.transformToByteArray());
};

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    e?.name === 'NoSuchKey' ||
    e?.name === 'NotFound' ||
    e?.Code === 'NoSuchKey' ||
    e?.$metadata?.httpStatusCode === 404 ||
    e?.$metadata?.httpStatusCode === 403 // S3 returns 403 for missing keys without ListBucket
  );
}

async function getCached(bucket: string, key: string, getObject: GetObjectFn): Promise<Buffer> {
  const id = `${bucket}/${key}`;
  let pending = cache.get(id);
  if (!pending) {
    pending = getObject(bucket, key).catch((err: unknown) => {
      cache.delete(id); // let the next invocation retry
      if (err instanceof ComposeError) throw err;
      if (isNotFound(err)) {
        throw new ComposeError('ASSET_MISSING', `Asset not found: s3://${bucket}/${key}`, { cause: err });
      }
      throw err;
    });
    cache.set(id, pending);
  }
  return pending;
}

/** Loads and caches the Santa hat PNG (`assets/hats/santa.png`). */
export function loadHatAsset(
  bucket: string,
  getObject: GetObjectFn = defaultGetObject,
): Promise<Buffer> {
  return getCached(bucket, HAT_KEY, getObject);
}

/** Loads and caches a single verdict frame (`assets/frames/{eventId}/{verdict}.png`). */
export function loadFrameAsset(
  bucket: string,
  eventId: string,
  verdict: Verdict,
  getObject: GetObjectFn = defaultGetObject,
): Promise<Buffer> {
  if (verdict !== 'nice' && verdict !== 'naughty') {
    return Promise.reject(new ComposeError('INTERNAL', `Unknown verdict: ${String(verdict)}`));
  }
  return getCached(bucket, frameKey(eventId, verdict), getObject);
}

/**
 * Loads the hat and both verdict frames, fetching each from S3 at most once per
 * Lambda container.
 *
 * @throws ComposeError('ASSET_MISSING') if any asset does not exist.
 */
export async function loadComposeAssets(
  bucket: string,
  eventId: string,
  getObject: GetObjectFn = defaultGetObject,
): Promise<ComposeAssets> {
  const [hat, nice, naughty] = await Promise.all([
    loadHatAsset(bucket, getObject),
    loadFrameAsset(bucket, eventId, 'nice', getObject),
    loadFrameAsset(bucket, eventId, 'naughty', getObject),
  ]);
  return { hat, frames: { nice, naughty } };
}

export function getComposeAssetCacheSize(): number {
  return cache.size;
}

export function clearComposeAssetCache(): void {
  cache.clear();
}
