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
  type Verdict,
  type WsSendClient,
} from "../../../shared/lib/index.js";

export const FINAL_CACHE_CONTROL = "public, max-age=86400";
export const DEFAULT_STUB_DELAY_MS = 2000;

const INVALID_ANALYSIS_MESSAGE = "Missing stored analysis or verdict for photo";
const DEFAULT_INTERNAL_ERROR_MESSAGE = "Internal photo processing failure";

export interface S3SendClient {
  send(command: any): Promise<any>;
}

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

function requireEnv(name: "TABLE_NAME" | "WS_ENDPOINT"): string {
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

function hasValidStoredAnalysis(
  session: PhotoSessionItem | null,
): session is PhotoSessionItem & { analysis: FaceAnalysis; verdict: Verdict } {
  if (!session) {
    return false;
  }
  if (
    typeof session.analysis !== "object" ||
    session.analysis === null ||
    Array.isArray(session.analysis)
  ) {
    return false;
  }
  return isVerdict(session.verdict);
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
    if (!bucket || !rawKey) {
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
      }
      continue;
    }

    const { verdict } = session;
    const finalKey = buildFinalPhotoKey(photoId);

    try {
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
        await notifyKiosk({
          tableName,
          wsEndpoint,
          photoId,
          message: {
            status: "done",
            key: finalKey,
            verdict,
          },
          ddbClient,
          wsClient,
        });
      }
    } catch (err: unknown) {
      const errorMessage = getErrorMessage(err);
      let shouldNotifyError = true;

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
        shouldNotifyError = true;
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
  }
}
