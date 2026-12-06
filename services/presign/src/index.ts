import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  buildRawShotKey,
  validateEventId,
  validatePhotoId,
} from "../../../shared/lib/photo-id.js";
import {
  getDynamoDBDocumentClient,
  getSessionItem,
} from "../../../shared/lib/set-status.js";
import type {
  DdbSendClient,
  PresignErrorCode,
  PresignResponse as PresignPayload,
  ShotKey,
  Verdict,
} from "../../../shared/lib/types.js";
import { validateAnalysis } from "./validate-analysis.js";
import { acceptShotAnalysis, AnalysisAcceptanceError, canonicalAnalysisHash } from "../../../shared/lib/session-store.js";

export const MAX_BODY_BYTES = 32768;
export const DEFAULT_EXPIRES_IN = 180;
export const MIN_EXPIRES_IN = 60;
export const MAX_EXPIRES_IN = 300;

const BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const ALLOWED_BODY_FIELDS = new Set(["photoId", "index", "eventId", "analysis", "expiresIn"]);

export interface PresignEvent {
  httpMethod?: string;
  headers?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    http?: {
      method?: string;
    };
  };
}

export interface PresignResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export type PresignSigner = (
  client: S3Client,
  command: PutObjectCommand,
  options: {
    expiresIn: number;
    signableHeaders: Set<string>;
    signingDate?: Date;
  },
) => Promise<string>;

export interface PresignDeps {
  s3?: S3Client;
  signer?: PresignSigner;
  ddbClient?: DdbSendClient;
  nowMs?: number;
  verdictFn?: (ratio: number) => Verdict | null;
}

type ParsedBodyResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; reason: "invalid" | "oversized" };

let s3Client: S3Client | undefined;

function getS3Client(inject?: S3Client): S3Client {
  if (inject) return inject;
  if (!s3Client) {
    s3Client = new S3Client({
      requestChecksumCalculation: "WHEN_REQUIRED",
    });
  }
  return s3Client;
}

function getCorsHeaders(origin: string | null): Record<string, string> {
  const allowed = process.env.ALLOWED_ORIGIN;
  if (!allowed) return {};
  if (origin === allowed) {
    return {
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "3600",
      Vary: "Origin",
    };
  }
  return {};
}

function response(
  statusCode: number,
  body: Record<string, unknown> | PresignPayload | string,
  extraHeaders: Record<string, string> = {},
): PresignResponse {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

function errorResponse(
  statusCode: number,
  code: PresignErrorCode,
  message: string,
  extraHeaders: Record<string, string> = {},
): PresignResponse {
  return response(statusCode, { code, message }, extraHeaders);
}

function serverError(
  cause: "configuration" | "ddb_update" | "signing", message: string, cors: Record<string, string>,
): PresignResponse {
  console.error(JSON.stringify({ event: "server_error", cause }));
  return errorResponse(500, "INTERNAL", message, cors);
}

function getMethod(event: PresignEvent | null | undefined): string | null {
  if (event?.requestContext?.http?.method) {
    return event.requestContext.http.method;
  }
  return event?.httpMethod || null;
}

function getHeader(
  event: PresignEvent | null | undefined,
  headerName: string,
): string | null {
  const headers = event?.headers;
  if (!headers) return null;
  const target = headerName.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === target);
  const value = key ? headers[key] : undefined;
  return typeof value === "string" ? value : null;
}

function isJsonContentType(contentType: string): boolean {
  const parts = contentType.split(";").map((p) => p.trim().toLowerCase());
  return parts[0] === "application/json";
}

function parseBody(event: PresignEvent | null | undefined): ParsedBodyResult {
  let raw = event?.body;
  if (!raw || typeof raw !== "string") {
    return { ok: false, reason: "invalid" };
  }

  if (event?.isBase64Encoded) {
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length % 4 !== 0 ||
      !BASE64_RE.test(trimmed)
    ) {
      return { ok: false, reason: "invalid" };
    }
    const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
    const approxBytes = (trimmed.length * 3) / 4 - padding;
    if (approxBytes > MAX_BODY_BYTES) {
      return { ok: false, reason: "oversized" };
    }
    try {
      raw = Buffer.from(trimmed, "base64").toString("utf-8");
    } catch {
      return { ok: false, reason: "invalid" };
    }
  }

  if (Buffer.byteLength(raw, "utf-8") > MAX_BODY_BYTES) {
    return { ok: false, reason: "oversized" };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

export async function handler(
  event: PresignEvent,
  _context?: unknown,
  deps: PresignDeps = {},
): Promise<PresignResponse> {
  const origin = getHeader(event, "origin");
  const cors = getCorsHeaders(origin);
  const bucketName = process.env.BUCKET_NAME?.trim();
  const tableName = process.env.TABLE_NAME?.trim();
  if (!bucketName || !tableName) {
    return serverError("configuration", "Server configuration error", cors);
  }
  const method = getMethod(event);

  if (method === "OPTIONS") {
    return {
      statusCode: 204,
      headers: { ...cors },
      body: "",
    };
  }

  if (method !== "POST") {
    return errorResponse(405, "INVALID_ANALYSIS", "Method not allowed", {
      Allow: "POST, OPTIONS",
      ...cors,
    });
  }

  const contentType = getHeader(event, "content-type");
  if (!contentType || !isJsonContentType(contentType)) {
    return errorResponse(415, "INVALID_ANALYSIS", "Unsupported media type", cors);
  }

  const parsed = parseBody(event);
  if (!parsed.ok) {
    if (parsed.reason === "oversized") {
      return errorResponse(
        413,
        "INVALID_ANALYSIS",
        "Request body too large",
        cors,
      );
    }
    return errorResponse(400, "INVALID_ANALYSIS", "Invalid request body", cors);
  }

  const { body } = parsed;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_BODY_FIELDS.has(key)) {
      return errorResponse(
        400,
        "INVALID_ANALYSIS",
        `Unknown field: ${key}`,
        cors,
      );
    }
  }

  const photoId = validatePhotoId(body.photoId);
  if (!photoId) {
    return errorResponse(400, "INVALID_ANALYSIS", "Invalid photoId", cors);
  }

  const index = body.index;
  if (index !== 1 && index !== 2 && index !== 3) {
    return errorResponse(400, "INVALID_ANALYSIS", "index must be 1, 2, or 3", cors);
  }
  const eventId = validateEventId(body.eventId);
  if (!eventId) return errorResponse(400, "INVALID_ANALYSIS", "Invalid eventId", cors);

  let expiresIn = DEFAULT_EXPIRES_IN;
  if (body.expiresIn !== undefined) {
    if (
      typeof body.expiresIn !== "number" ||
      !Number.isInteger(body.expiresIn) ||
      body.expiresIn < MIN_EXPIRES_IN ||
      body.expiresIn > MAX_EXPIRES_IN
    ) {
      return errorResponse(
        400,
        "INVALID_ANALYSIS",
        "expiresIn must be an integer between 60 and 300",
        cors,
      );
    }
    expiresIn = body.expiresIn;
  }

  const validated = validateAnalysis(
    body.analysis,
    deps.verdictFn ? { verdictFn: deps.verdictFn } : undefined,
  );
  if (!validated.ok) {
    return errorResponse(400, validated.code, validated.message, cors);
  }

  const nowMs = deps.nowMs ?? Date.now();
  const ddb = deps.ddbClient ?? getDynamoDBDocumentClient();
  let verdict: Verdict | undefined;
  let signingMs: number;
  const expectedHash = canonicalAnalysisHash(validated.analysis);
  async function currentUploadTtl(): Promise<number> {
    const session = await getSessionItem(tableName!, photoId!, ddb);
    if (session?.schemaVersion !== 2 || session.status !== "connected" || session.eventId !== eventId
      || !Number.isFinite(session.ttl) || session.shots?.[String(index) as ShotKey]?.analysisHash !== expectedHash) {
      throw new AnalysisAcceptanceError("SESSION_UNAVAILABLE");
    }
    return session.ttl;
  }
  function persistenceFailure(error: unknown): PresignResponse {
    if (error instanceof AnalysisAcceptanceError) {
      return errorResponse(error.code === "INVALID_ANALYSIS" ? 400 : 409, error.code, error.message, cors);
    }
    return serverError("ddb_update", "Failed to save analysis", cors);
  }
  try {
    const accepted = await acceptShotAnalysis({
      tableName, photoId, index, eventId, analysis: validated.analysis, nowMs, client: ddb, verdictFn: deps.verdictFn,
    });
    verdict = accepted.verdict;
    const ttl = await currentUploadTtl();
    signingMs = deps.nowMs ?? Date.now();
    const remaining = ttl - Math.floor(signingMs / 1000);
    if (remaining < MIN_EXPIRES_IN) throw new AnalysisAcceptanceError("SESSION_UNAVAILABLE");
    expiresIn = Math.min(expiresIn, remaining);
  } catch (error) {
    return persistenceFailure(error);
  }

  const key = buildRawShotKey(photoId, index);
  const client = getS3Client(deps.s3);
  const command = new PutObjectCommand({
    Bucket: bucketName,
    Key: key,
    ContentType: "image/jpeg",
    IfNoneMatch: "*",
  });

  let uploadUrl: string;
  try {
    const signOptions = {
      expiresIn,
      signableHeaders: new Set(["content-type", "host", "if-none-match"]),
      signingDate: new Date(signingMs),
    };
    uploadUrl = deps.signer
      ? await deps.signer(client, command, signOptions)
      : await getSignedUrl(client, command, signOptions);
  } catch {
    return serverError("signing", "Failed to generate upload URL", cors);
  }
  try {
    const ttl = await currentUploadTtl();
    const expiresAt = Math.floor(signingMs / 1000) + expiresIn;
    if (ttl < expiresAt || expiresAt <= Math.floor((deps.nowMs ?? Date.now()) / 1000)) {
      throw new AnalysisAcceptanceError("SESSION_UNAVAILABLE");
    }
  } catch (error) {
    return persistenceFailure(error);
  }

  const payload: PresignPayload = {
    uploadUrl, key, expiresIn, ...(index === 3 ? { verdict: verdict! } : {}),
    headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
  };
  return response(200, payload, cors);
}
