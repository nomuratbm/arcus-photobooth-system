import {
  ApiGatewayManagementApiClient,
  GoneException,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { validatePhotoId } from "./photo-id.js";
import { getSessionItem } from "./set-status.js";
import {
  isErrorCode,
  isVerdict,
  type KioskMessage,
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

function validateKioskMessage(message: unknown): KioskMessage {
  if (!message || typeof message !== "object") {
    throw new TypeError("message must be an object");
  }

  const candidate = message as Record<string, unknown>;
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
      status: "error",
      code: candidate.code,
      message: candidate.message,
    };
  }

  throw new RangeError('message status must be "done" or "error"');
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

  if (!connectionId) {
    return { delivered: false, reason: "no_connection" };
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
