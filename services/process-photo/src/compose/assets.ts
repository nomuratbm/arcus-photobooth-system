import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ComposeError } from './errors.js';
import { photoSlotsForFrame, unionSlots } from './slots.js';
import type { Rect, Verdict, VerdictFrames } from './apply-frame.js';

export interface ComposeAssets {
  hat: Buffer;
  frames: Required<VerdictFrames>;
  /** The three photo slots shared by both verdict frames, in final-canvas pixel space. */
  slots: readonly Rect[];
}

export type GetObjectFn = (bucket: string, key: string) => Promise<Buffer>;

export const HAT_KEY = 'assets/hats/santa.png';

/**
 * The single frame set this service renders.
 *
 * Sessions still carry an `eventId` for connect/presign validation and DynamoDB
 * routing, but frame art is not per-event: every strip is framed with
 * `assets/frames/default/nice.png` or `naughty.png`. Pinning the folder means a
 * session that arrives with any other event id still renders, instead of failing
 * with `ASSET_MISSING` on a frame set that was never uploaded.
 */
export const FRAME_EVENT = 'default';

export const frameKey = (verdict: Verdict) => `assets/frames/${FRAME_EVENT}/${verdict}.png`;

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
    e?.$metadata?.httpStatusCode === 404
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
      // A 403 can mean a broken role policy; do not close the guest session as bad input.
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

/** Loads and caches a single verdict frame (`assets/frames/default/{verdict}.png`). */
export function loadFrameAsset(
  bucket: string,
  verdict: Verdict,
  getObject: GetObjectFn = defaultGetObject,
): Promise<Buffer> {
  if (verdict !== 'nice' && verdict !== 'naughty') {
    return Promise.reject(new ComposeError('INTERNAL', `Unknown verdict: ${String(verdict)}`));
  }
  return getCached(bucket, frameKey(verdict), getObject);
}

/**
 * Loads the hat and both verdict frames, fetching each from S3 at most once per
 * Lambda container.
 *
 * The two frames rarely share pixel-identical photo windows, so the session
 * lays photos out on the union of both. They must still expose the same number
 * of windows.
 *
 * @throws ComposeError('ASSET_MISSING') if any asset does not exist, or the verdict
 * pair exposes a different photo window count.
 */
export async function loadComposeAssets(
  bucket: string,
  getObject: GetObjectFn = defaultGetObject,
): Promise<ComposeAssets> {
  const [hat, nice, naughty] = await Promise.all([
    loadHatAsset(bucket, getObject),
    loadFrameAsset(bucket, 'nice', getObject),
    loadFrameAsset(bucket, 'naughty', getObject),
  ]);
  const [niceSlots, naughtySlots] = await Promise.all([photoSlotsForFrame(nice), photoSlotsForFrame(naughty)]);
  return { hat, frames: { nice, naughty }, slots: unionSlots(niceSlots, naughtySlots) };
}

export function getComposeAssetCacheSize(): number {
  return cache.size;
}

export function clearComposeAssetCache(): void {
  cache.clear();
}
