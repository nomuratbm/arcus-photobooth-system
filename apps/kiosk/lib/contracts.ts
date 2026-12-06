import type {
  ErrorCode,
  FaceAnalysis,
  KioskMessage,
  PresignRequest,
  PresignResponse,
  ShotIndex,
  Verdict,
} from "../../../shared/contracts";

// Browser-safe v2 wire DTOs are shared with the backend through the type-only
// `shared/contracts` entry point (erased at build; no runtime AWS import).
export type {
  ErrorCode,
  FaceAnalysis,
  KioskMessage,
  PresignRequest,
  PresignResponse,
  ShotIndex,
  Verdict,
};

export type LookOption = {
  id: string;
  label: string;
};

export type PublicConfig = {
  wsUrl: string;
  presignUrl: string;
  cloudfrontDomain: string;
  eventId: string;
  frames: LookOption[];
  backgrounds: LookOption[];
};

export type BoothConfig = {
  wsUrl: string;
  presignUrl: string;
  cloudfrontDomain: string;
  eventId: string;
  frameId: string;
  bgId: string;
  cameraId: string;
};

export type PrintPhoto = {
  photoId: string;
  url: string;
  /** "strip" is the composited final; "raw" is one original camera shot. */
  kind: "strip" | "raw";
  /** Guest session this photo belongs to. */
  sessionId: string;
  /** 1-based capture index; only set for raw shots. */
  shot?: number;
};

/**
 * v2 socket result the kiosk waits on. Done carries the final key and the
 * server verdict; error carries a typed code and a guest-safe message.
 */
export type WebSocketMessage = KioskMessage;

const ERROR_CODES: readonly ErrorCode[] = [
  "NO_FACE",
  "INVALID_ANALYSIS",
  "ASSET_MISSING",
  "INTERNAL",
];

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

function isVerdict(value: unknown): value is Verdict {
  return value === "nice" || value === "naughty";
}

export const PHOTO_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Number of photos captured per guest session (composited into one strip). */
export const SHOT_COUNT = 3;

/** S3 key for one shot of a session: raw/{sessionId}/{index}.jpg */
export function rawShotKey(sessionId: string, index: number): string {
  return `raw/${sessionId}/${index}.jpg`;
}

export function finalImageUrl(domain: string, key: string): string {
  const host = domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const path = key.replace(/^\/+/, "");
  return `https://${host}/${path}`;
}

export function parseWebSocketMessage(data: unknown): WebSocketMessage | null {
  if (typeof data !== "string") return null;

  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }

  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;

  if (
    record.status === "done" &&
    typeof record.key === "string" &&
    isVerdict(record.verdict)
  ) {
    return { schemaVersion: 2, status: "done", key: record.key, verdict: record.verdict };
  }

  if (record.status === "error" && typeof record.message === "string") {
    return {
      schemaVersion: 2,
      status: "error",
      code: isErrorCode(record.code) ? record.code : "INTERNAL",
      message: record.message,
    };
  }

  return null;
}
