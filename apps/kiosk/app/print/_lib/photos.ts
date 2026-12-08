import "server-only";

import {
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type HeadObjectCommandOutput,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";
import {
  buildFinalPhotoUrl,
  normalizeCloudFrontDomain,
  parseFinalPhotoKey,
  parseVerdict,
  type ProcessedPhoto,
  type RawPhoto,
  type Verdict,
} from "./types";
import { collectRawPhotos, type RawObject } from "./raw-shots";
import { resolveAwsCredentials, resolveAwsRegion, resolveBucketName } from "../../../lib/aws-config";

const FINAL_PREFIX = "final/";
const RAW_PREFIX = "raw/";
const MAX_LIST_PAGES = 20;
const MAX_LISTED_PHOTOS = 500;
const HEAD_CONCURRENCY = 8;
const VERDICT_CACHE_TTL_MS = 5 * 60 * 1000;
const VERDICT_CACHE_MAX_SIZE = 1000;

export type PrintPhotosErrorCode =
  | "NOT_CONFIGURED"
  | "ACCESS_DENIED"
  | "NOT_FOUND"
  | "CREDENTIALS_ERROR"
  | "NETWORK_ERROR"
  | "STORAGE_ERROR";

export class PrintPhotosError extends Error {
  readonly status: number;
  readonly code: PrintPhotosErrorCode;

  constructor(message: string, status: number, code: PrintPhotosErrorCode) {
    super(message);
    this.name = "PrintPhotosError";
    this.status = status;
    this.code = code;
  }
}

export interface S3Like {
  send(command: ListObjectsV2Command): Promise<ListObjectsV2CommandOutput>;
  send(command: HeadObjectCommand): Promise<HeadObjectCommandOutput>;
}

type VerdictCacheEntry = {
  verdict: Verdict | null;
  expiresAt: number;
};

const verdictCache = new Map<string, VerdictCacheEntry>();

let sharedS3Client: S3Client | undefined;
let sharedS3Region: string | undefined;

function getS3Client(region: string): S3Client {
  if (!sharedS3Client || sharedS3Region !== region) {
    sharedS3Client = new S3Client({ region, credentials: resolveAwsCredentials() });
    sharedS3Region = region;
  }
  return sharedS3Client;
}

export function extractVerdictFromMetadata(
  metadata: Record<string, string> | undefined,
): Verdict | null {
  if (!metadata) return null;
  for (const [key, value] of Object.entries(metadata)) {
    if (key.toLowerCase() === "verdict") {
      return parseVerdict(value);
    }
  }
  return null;
}

function getCachedVerdict(cacheKey: string, nowMs: number): Verdict | null | undefined {
  const entry = verdictCache.get(cacheKey);
  if (!entry) return undefined;
  if (entry.expiresAt <= nowMs) {
    verdictCache.delete(cacheKey);
    return undefined;
  }
  return entry.verdict;
}

function setCachedVerdict(cacheKey: string, verdict: Verdict | null, nowMs: number): void {
  if (verdictCache.size >= VERDICT_CACHE_MAX_SIZE) {
    for (const [key, entry] of verdictCache) {
      if (entry.expiresAt <= nowMs) verdictCache.delete(key);
    }
    if (verdictCache.size >= VERDICT_CACHE_MAX_SIZE) {
      const oldestKey = verdictCache.keys().next().value;
      if (oldestKey !== undefined) verdictCache.delete(oldestKey);
    }
  }
  verdictCache.set(cacheKey, {
    verdict,
    expiresAt: nowMs + VERDICT_CACHE_TTL_MS,
  });
}

export function clearVerdictCache(): void {
  verdictCache.clear();
}

function classifyS3Error(error: unknown): PrintPhotosError {
  if (error instanceof PrintPhotosError) return error;

  const record =
    typeof error === "object" && error !== null
      ? (error as {
          name?: unknown;
          Code?: unknown;
          code?: unknown;
          $metadata?: { httpStatusCode?: unknown };
        })
      : {};

  const name = typeof record.name === "string" ? record.name : "";
  const code =
    typeof record.Code === "string"
      ? record.Code
      : typeof record.code === "string"
        ? record.code
        : "";
  const httpStatus =
    typeof record.$metadata?.httpStatusCode === "number"
      ? record.$metadata.httpStatusCode
      : 0;

  if (
    httpStatus === 403 ||
    name === "AccessDenied" ||
    code === "AccessDenied" ||
    name === "Forbidden"
  ) {
    return new PrintPhotosError(
      "Access to print storage was denied.",
      403,
      "ACCESS_DENIED",
    );
  }

  if (name === "NoSuchBucket" || code === "NoSuchBucket") {
    return new PrintPhotosError(
      "Configured print storage bucket was not found.",
      503,
      "NOT_FOUND",
    );
  }

  if (
    name === "CredentialsProviderError" ||
    name === "InvalidAccessKeyId" ||
    name === "SignatureDoesNotMatch" ||
    name === "ExpiredToken"
  ) {
    return new PrintPhotosError(
      "Print storage credentials are not available.",
      503,
      "CREDENTIALS_ERROR",
    );
  }

  if (
    name === "TimeoutError" ||
    name === "NetworkingError" ||
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT"
  ) {
    return new PrintPhotosError(
      "Could not reach print storage. Try refreshing.",
      502,
      "NETWORK_ERROR",
    );
  }

  return new PrintPhotosError(
    "Could not load processed photos from storage.",
    502,
    "STORAGE_ERROR",
  );
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export interface ListProcessedPhotosOptions {
  bucket?: string;
  region?: string;
  cloudfrontDomain?: string;
  s3Client?: S3Like;
  useCache?: boolean;
  maxPhotos?: number;
  concurrency?: number;
}

type ListedEntry = {
  key: string;
  photoId: string;
  url: string;
  lastModifiedMs: number;
  etag: string;
};

export async function listProcessedPhotos(
  options: ListProcessedPhotosOptions = {},
): Promise<ProcessedPhoto[]> {
  const bucket = (options.bucket ?? resolveBucketName())?.trim();
  const region = (options.region ?? resolveAwsRegion())?.trim();
  const rawDomain =
    options.cloudfrontDomain ??
    process.env.NEXT_PUBLIC_CLOUDFRONT_DOMAIN ??
    process.env.CLOUDFRONT_DOMAIN;
  const domain = normalizeCloudFrontDomain(rawDomain);

  if (!bucket || !region || !domain) {
    // Names only, never values: hosted misconfiguration becomes diagnosable
    // from the API response alone, without console or log access.
    const missing = [
      !bucket && "NEXT_PUBLIC_BUCKET_NAME (or BUCKET_NAME)",
      !region && "PHOTOBOOTH_AWS_REGION (or AWS_REGION)",
      !domain && "NEXT_PUBLIC_CLOUDFRONT_DOMAIN (or CLOUDFRONT_DOMAIN)",
    ].filter(Boolean);
    throw new PrintPhotosError(
      `Print storage is not configured. Missing: ${missing.join(", ")}.`,
      503,
      "NOT_CONFIGURED",
    );
  }

  const s3: S3Like = options.s3Client ?? getS3Client(region);
  const maxPhotos = options.maxPhotos ?? MAX_LISTED_PHOTOS;
  const concurrency = Math.max(1, options.concurrency ?? HEAD_CONCURRENCY);
  const useCache = options.useCache ?? true;

  const byKey = new Map<string, ListedEntry>();
  let continuationToken: string | undefined;
  let pages = 0;

  try {
    do {
      pages += 1;
      const response = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: FINAL_PREFIX,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        }),
      );

      for (const item of response.Contents ?? []) {
        const parsed = parseFinalPhotoKey(item.Key);
        if (!parsed) continue;

        const url = buildFinalPhotoUrl(domain, parsed.key);
        if (!url) continue;

        const lastModifiedMs = item.LastModified?.getTime() ?? 0;
        const existing = byKey.get(parsed.key);
        if (!existing || lastModifiedMs > existing.lastModifiedMs) {
          byKey.set(parsed.key, {
            key: parsed.key,
            photoId: parsed.photoId,
            url,
            lastModifiedMs,
            etag: item.ETag ?? "",
          });
        }
      }

      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken && pages < MAX_LIST_PAGES);
  } catch (error) {
    const classified = classifyS3Error(error);
    console.error(`[print/photos] list failed (${classified.code})`);
    throw classified;
  }

  const sorted = Array.from(byKey.values())
    .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs || a.key.localeCompare(b.key))
    .slice(0, maxPhotos);

  const nowMs = Date.now();

  const photos = await mapWithConcurrency(sorted, concurrency, async (entry) => {
    const cacheKey = `${bucket}|${entry.key}|${entry.etag || entry.lastModifiedMs}`;
    let verdict: Verdict | null | undefined = useCache
      ? getCachedVerdict(cacheKey, nowMs)
      : undefined;

    if (verdict === undefined) {
      try {
        const head = await s3.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: entry.key,
          }),
        );
        verdict = extractVerdictFromMetadata(head.Metadata);
        if (useCache) {
          setCachedVerdict(cacheKey, verdict, nowMs);
        }
      } catch (error) {
        const classified = classifyS3Error(error);
        console.warn(`[print/photos] head failed for ${entry.key} (${classified.code})`);
        verdict = null;
      }
    }

    return {
      key: entry.key,
      photoId: entry.photoId,
      url: entry.url,
      lastModified: new Date(entry.lastModifiedMs).toISOString(),
      verdict,
    } satisfies ProcessedPhoto;
  });

  return photos;
}

export interface ListRawPhotosOptions {
  bucket?: string;
  region?: string;
  s3Client?: S3Like;
  maxObjects?: number;
}

/**
 * The original camera shots behind the finished strips, newest session first
 * with shots ascending. Listing them is an extra on the desk rather than its
 * purpose, so every failure - unconfigured storage, a denied `raw/` prefix, no
 * network - degrades to an empty list instead of failing the photo response.
 */
export async function listRawPhotos(
  options: ListRawPhotosOptions = {},
): Promise<RawPhoto[]> {
  const bucket = (options.bucket ?? resolveBucketName())?.trim();
  const region = (options.region ?? resolveAwsRegion())?.trim();
  if (!bucket || !region) return [];

  const s3: S3Like = options.s3Client ?? getS3Client(region);
  const maxObjects = options.maxObjects ?? MAX_LISTED_PHOTOS;
  const objects: RawObject[] = [];
  let continuationToken: string | undefined;
  let pages = 0;

  try {
    do {
      pages += 1;
      const response = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: RAW_PREFIX,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        }),
      );

      for (const item of response.Contents ?? []) {
        objects.push({
          key: item.Key ?? "",
          lastModifiedMs: item.LastModified?.getTime() ?? 0,
        });
      }

      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (
      continuationToken &&
      pages < MAX_LIST_PAGES &&
      objects.length < maxObjects
    );
  } catch (error) {
    const classified = classifyS3Error(error);
    console.warn(`[print/photos] raw listing failed (${classified.code})`);
    return [];
  }

  return collectRawPhotos(objects).slice(0, maxObjects);
}
