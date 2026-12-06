import { CopyObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Context, S3Event } from "aws-lambda";
import {
  buildFinalPhotoKey,
  getSessionItem,
  isVerdict,
  normalizeWsEndpoint,
  notifyKiosk,
  parseRawPhotoKey,
  setStatus,
  type DdbSendClient,
  type FaceAnalysis,
  type PhotoSessionItem,
  type S3SendClient,
  type Verdict,
  type WsSendClient,
} from "../../../shared/lib/index.js";

export type { S3SendClient };

export const FINAL_CACHE_CONTROL = "public, max-age=86400";
export const DEFAULT_STUB_DELAY_MS = 2000;

const INVALID_ANALYSIS_MESSAGE = "Missing stored analysis or verdict for photo";
const DEFAULT_INTERNAL_ERROR_MESSAGE = "Internal photo processing failure";

export interface StubHandlerDeps {
  s3Client?: S3SendClient;
  ddbClient?: DdbSendClient;
  wsClient?: WsSendClient;
  sleepFn?: (ms: number) => Promise<void>;
  nowMs?: number | (() => number);
}

let s3ClientInstance: S3Client | null = null;

function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client({});
  }
  return s3ClientInstance;
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function requireEnv(
  name: "BUCKET_NAME" | "TABLE_NAME" | "WS_ENDPOINT",
): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function parseStubDelayMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_STUB_DELAY_MS;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(
      `Invalid STUB_DELAY_MS: expected a non-negative integer, received "${raw}"`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new RangeError(
      `Invalid STUB_DELAY_MS: expected a safe non-negative integer, received "${raw}"`,
    );
  }
  return parsed;
}

function resolveNowMs(nowMs: StubHandlerDeps["nowMs"]): number | undefined {
  if (nowMs === undefined) {
    return undefined;
  }
  return typeof nowMs === "function" ? nowMs() : nowMs;
}

function buildCopySource(bucket: string, key: string): string {
  return `${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isPositiveFiniteInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0
  );
}

function hasValidStoredAnalysis(
  session: PhotoSessionItem | null,
): session is PhotoSessionItem & { analysis: FaceAnalysis; verdict: Verdict } {
  if (!session || !isVerdict(session.verdict)) {
    return false;
  }
  const analysis: unknown = session.analysis;
  if (!isPlainObject(analysis)) {
    return false;
  }
  if (
    !isPositiveFiniteInteger(analysis.width) ||
    !isPositiveFiniteInteger(analysis.height)
  ) {
    return false;
  }
  if (
    typeof analysis.smileRatio !== "number" ||
    !Number.isFinite(analysis.smileRatio)
  ) {
    return false;
  }
  return Array.isArray(analysis.faces) && analysis.faces.length > 0;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  return DEFAULT_INTERNAL_ERROR_MESSAGE;
}

export async function handler(
  event: S3Event,
  _context?: Context,
  deps: StubHandlerDeps = {},
): Promise<void> {
  if (!event || !Array.isArray(event.Records) || event.Records.length === 0) {
    return;
  }

  const expectedBucket = requireEnv("BUCKET_NAME");
  const tableName = requireEnv("TABLE_NAME");
  const wsEndpoint = normalizeWsEndpoint(requireEnv("WS_ENDPOINT"));
  const delayMs = parseStubDelayMs(process.env.STUB_DELAY_MS);

  const s3Client = deps.s3Client ?? getS3Client();
  const ddbClient = deps.ddbClient;
  const wsClient = deps.wsClient;
  const sleepFn = deps.sleepFn ?? defaultSleep;

  for (const record of event.Records) {
    const bucket = record?.s3?.bucket?.name;
    const rawKey = record?.s3?.object?.key;
    if (!bucket || !rawKey || bucket !== expectedBucket) {
      continue;
    }

    const parsed = parseRawPhotoKey(rawKey);
    if (!parsed) {
      continue;
    }

    const { photoId, key } = parsed;

    const claim = await setStatus({
      tableName,
      photoId,
      status: "processing",
      client: ddbClient,
      nowMs: resolveNowMs(deps.nowMs),
    });

    if (!claim.updated) {
      continue;
    }

    let completedJob: { finalKey: string; verdict: Verdict } | null = null;

    try {
      const session = await getSessionItem(tableName, photoId, ddbClient);
      if (!hasValidStoredAnalysis(session)) {
        const errorResult = await setStatus({
          tableName,
          photoId,
          status: "error",
          errorCode: "INVALID_ANALYSIS",
          errorMessage: INVALID_ANALYSIS_MESSAGE,
          client: ddbClient,
          nowMs: resolveNowMs(deps.nowMs),
        });
        if (errorResult.updated) {
          try {
            await notifyKiosk({
              tableName,
              wsEndpoint,
              photoId,
              message: {
                status: "error",
                code: "INVALID_ANALYSIS",
                message: INVALID_ANALYSIS_MESSAGE,
              },
              ddbClient,
              wsClient,
            });
          } catch (notifyErr: unknown) {
            console.warn(
              JSON.stringify({
                event: "invalid_analysis_notification_failed",
                photoId,
                error: getErrorMessage(notifyErr),
              }),
            );
          }
        }
        continue;
      }

      const { verdict } = session;
      const finalKey = buildFinalPhotoKey(photoId);

      await sleepFn(delayMs);

      await s3Client.send(
        new CopyObjectCommand({
          Bucket: bucket,
          CopySource: buildCopySource(bucket, key),
          Key: finalKey,
          MetadataDirective: "REPLACE",
          ContentType: "image/jpeg",
          CacheControl: FINAL_CACHE_CONTROL,
          Metadata: { verdict },
        }),
      );

      const doneResult = await setStatus({
        tableName,
        photoId,
        status: "done",
        verdict,
        client: ddbClient,
        nowMs: resolveNowMs(deps.nowMs),
      });

      if (doneResult.updated) {
        completedJob = { finalKey, verdict };
      }
    } catch (err: unknown) {
      const errorMessage = getErrorMessage(err);
      let shouldNotifyError = false;

      try {
        const errorResult = await setStatus({
          tableName,
          photoId,
          status: "error",
          errorCode: "INTERNAL",
          errorMessage,
          client: ddbClient,
          nowMs: resolveNowMs(deps.nowMs),
        });
        shouldNotifyError = errorResult.updated;
      } catch {
        shouldNotifyError = false;
      }

      if (shouldNotifyError) {
        try {
          await notifyKiosk({
            tableName,
            wsEndpoint,
            photoId,
            message: {
              status: "error",
              code: "INTERNAL",
              message: errorMessage,
            },
            ddbClient,
            wsClient,
          });
        } catch {}
      }

      throw err;
    }

    if (completedJob) {
      try {
        await notifyKiosk({
          tableName,
          wsEndpoint,
          photoId,
          message: {
            status: "done",
            key: completedJob.finalKey,
            verdict: completedJob.verdict,
          },
          ddbClient,
          wsClient,
        });
      } catch (notifyErr: unknown) {
        console.warn(
          JSON.stringify({
            event: "done_notification_failed",
            photoId,
            error: getErrorMessage(notifyErr),
          }),
        );
      }
    }
  }
}
