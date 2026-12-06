import {
  ApiGatewayManagementApiClient,
  GoneException,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { buildFinalPhotoKey, validatePhotoId } from "./photo-id.js";
import { getSessionItem } from "./set-status.js";
import {
  isErrorCode,
  isVerdict,
  type KioskMessage,
  type LegacyKioskMessage,
  type PhotoSessionItem,
  type NotifyKioskOptions,
  type NotifyKioskResult,
} from "./types.js";

let wsClientInstance: ApiGatewayManagementApiClient | null = null;
let currentEndpoint: string | null = null;

export function normalizeWsEndpoint(endpoint: string): string {
  if (typeof endpoint !== "string") {
    throw new RangeError("wsEndpoint must be a non-empty string");
  }

  const trimmed = endpoint.trim();
  if (trimmed.length === 0) {
    throw new RangeError("wsEndpoint must be a non-empty string");
  }

  const candidate = /^wss:\/\//i.test(trimmed)
    ? `https://${trimmed.slice("wss://".length)}`
    : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new RangeError(`Invalid wsEndpoint URL: ${endpoint}`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new RangeError("wsEndpoint must use wss://, https://, or http://");
  }

  return parsed.toString().replace(/\/+$/, "");
}

export function getWebSocketClient(
  endpoint: string,
): ApiGatewayManagementApiClient {
  const normalized = normalizeWsEndpoint(endpoint);
  if (!wsClientInstance || currentEndpoint !== normalized) {
    wsClientInstance = new ApiGatewayManagementApiClient({
      endpoint: normalized,
    });
    currentEndpoint = normalized;
  }
  return wsClientInstance;
}

export function resetWebSocketClient(): void {
  wsClientInstance = null;
  currentEndpoint = null;
}

function validateKioskMessage(message: unknown): KioskMessage | LegacyKioskMessage {
  if (!message || typeof message !== "object") {
    throw new TypeError("message must be an object");
  }

  const candidate = message as Record<string, unknown>;
  if (candidate.schemaVersion !== undefined && candidate.schemaVersion !== 2) {
    throw new RangeError("Unsupported message schemaVersion");
  }
  const version = candidate.schemaVersion === 2 ? { schemaVersion: 2 as const } : {};
  if (candidate.status === "done") {
    if (
      typeof candidate.key !== "string" ||
      candidate.key.trim().length === 0
    ) {
      throw new RangeError("done message key must be a non-empty string");
    }
    if (!isVerdict(candidate.verdict)) {
      throw new RangeError('done message verdict must be "nice" or "naughty"');
    }
    return {
      ...version,
      status: "done",
      key: candidate.key,
      verdict: candidate.verdict,
    };
  }

  if (candidate.status === "error") {
    if (!isErrorCode(candidate.code)) {
      throw new RangeError("error message code must be a valid ErrorCode");
    }
    if (
      typeof candidate.message !== "string" ||
      candidate.message.trim().length === 0
    ) {
      throw new RangeError("error message text must be a non-empty string");
    }
    return {
      ...version,
      status: "error",
      code: candidate.code,
      message: candidate.message,
    };
  }

  throw new RangeError('message status must be "done" or "error"');
}

export function terminalSessionMessage(session: PhotoSessionItem): KioskMessage | null {
  if (session.schemaVersion !== 2) return null;
  if (session.status === "done") {
    if (session.finalKey !== buildFinalPhotoKey(session.photoId) || !isVerdict(session.verdict)) {
      throw new Error("Invalid durable done result");
    }
    return { schemaVersion: 2, status: "done", key: session.finalKey, verdict: session.verdict };
  }
  if (session.status === "error") {
    if (!isErrorCode(session.errorCode) || !session.error?.trim()) {
      throw new Error("Invalid durable error result");
    }
    return { schemaVersion: 2, status: "error", code: session.errorCode, message: session.error };
  }
  return null;
}

function isGoneError(err: unknown): boolean {
  if (err instanceof GoneException) {
    return true;
  }
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const record = err as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    record.name === "GoneException" ||
    record.$metadata?.httpStatusCode === 410
  );
}

export async function notifyKiosk(
  options: NotifyKioskOptions,
): Promise<NotifyKioskResult> {
  if (!options || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }

  if (
    typeof options.tableName !== "string" ||
    options.tableName.trim().length === 0
  ) {
    throw new RangeError("tableName must be a non-empty string");
  }

  const photoId = validatePhotoId(options.photoId);
  if (!photoId) {
    throw new RangeError("photoId must be a valid lowercase UUID v4");
  }

  const normalizedEndpoint = normalizeWsEndpoint(options.wsEndpoint);
  const payload = validateKioskMessage(options.message);

  const session = await getSessionItem(
    options.tableName,
    photoId,
    options.ddbClient,
  );
  const connectionId =
    typeof session?.connectionId === "string"
      ? session.connectionId.trim()
      : "";

  if (!connectionId || (options.expectedConnectionId !== undefined && options.expectedConnectionId !== connectionId)) {
    return { delivered: false, reason: "no_connection" };
  }
  if (session?.schemaVersion === 2) {
    if (!Number.isFinite(session.ttl) || session.ttl <= Math.floor((options.nowMs ?? Date.now()) / 1000)) {
      return { delivered: false, reason: "no_connection" };
    }
    const durable = terminalSessionMessage(session);
    if (!("schemaVersion" in payload) || JSON.stringify(payload) !== JSON.stringify(durable)) {
      throw new RangeError("Schema-2 notifications must match the durable versioned result");
    }
  }

  const wsClient = options.wsClient ?? getWebSocketClient(normalizedEndpoint);

  try {
    await wsClient.send(
      new PostToConnectionCommand({
        ConnectionId: connectionId,
        Data: Buffer.from(JSON.stringify(payload)),
      }),
    );
    return { delivered: true, connectionId };
  } catch (err: unknown) {
    if (isGoneError(err)) {
      return { delivered: false, reason: "gone" };
    }
    throw err;
  }
}
