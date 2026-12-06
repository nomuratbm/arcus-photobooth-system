import { randomUUID } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import type { Context, S3Event } from "aws-lambda";
import {
  createSessionStore, createThreeShotHandler, normalizeWsEndpoint, notifyKiosk,
  type DdbSendClient, type S3SendClient, type SessionProcessorDependencies,
  type SessionStore, type WsSendClient,
} from "../../../shared/lib/index.js";
import { readSessionRawPhoto, saveFinalJpegToS3 } from "../../process-photo/src/s3.js";
import { validateSessionRawPhoto } from "../../process-photo/src/session-pipeline.js";
import { renderStubSession } from "./render.js";

export type { S3SendClient };
export { FINAL_CACHE_CONTROL } from "../../process-photo/src/s3.js";
export const DEFAULT_STUB_DELAY_MS = 2000;

export interface StubHandlerDeps {
  s3Client?: S3SendClient;
  ddbClient?: DdbSendClient;
  wsClient?: WsSendClient;
  sleepFn?: (ms: number) => Promise<void>;
  nowMs?: number | (() => number);
  store?: SessionStore;
  render?: SessionProcessorDependencies["render"];
  newLeaseToken?: () => string;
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
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 5000) {
    throw new RangeError("Invalid STUB_DELAY_MS: expected a safe integer from 0 to 5000");
  }
  return parsed;
}

export async function handler(
  event: S3Event,
  _context?: Context,
  deps: StubHandlerDeps = {},
): Promise<void> {
  if (process.env.ENVIRONMENT?.trim().toLowerCase() === "prod") {
    throw new Error("The development processor cannot run in production");
  }
  if (!event || !Array.isArray(event.Records) || event.Records.length === 0) return;

  const bucket = requireEnv("BUCKET_NAME");
  const tableName = requireEnv("TABLE_NAME");
  const wsEndpoint = normalizeWsEndpoint(requireEnv("WS_ENDPOINT"));
  const delayMs = parseStubDelayMs(process.env.STUB_DELAY_MS);
  const s3Client = deps.s3Client ?? getS3Client();
  const nowMs = () => typeof deps.nowMs === "function" ? deps.nowMs() : deps.nowMs ?? Date.now();

  await createThreeShotHandler({
    bucket,
    store: deps.store ?? createSessionStore(tableName, deps.ddbClient),
    readAndValidateRaw: async ({ bucket, key, analysis }) => {
      const image = await readSessionRawPhoto(bucket, key, s3Client);
      await validateSessionRawPhoto(image, analysis);
      return image;
    },
    render: async (input) => {
      await (deps.sleepFn ?? defaultSleep)(delayMs);
      return deps.render ? deps.render(input) : renderStubSession(input, s3Client);
    },
    writeFinal: (input) => saveFinalJpegToS3(input, s3Client),
    notify: (photoId, message) => notifyKiosk({
      tableName, wsEndpoint, photoId, message, ddbClient: deps.ddbClient,
      wsClient: deps.wsClient, nowMs: nowMs(),
    }),
    nowMs,
    newLeaseToken: deps.newLeaseToken ?? randomUUID,
  })(event, _context);
}
