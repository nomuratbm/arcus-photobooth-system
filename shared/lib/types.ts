import type { Face } from "../hat-math/types.js";
import type { KioskMessage, ShotKey } from "../contracts.js";

export type { Face, FaceBox, Point } from "../hat-math/types.js";
export type {
  KioskDoneMessage,
  KioskErrorMessage,
  KioskMessage,
  PresignErrorCode,
  PresignRequest,
  PresignResponse,
  ResumeRequest,
  ShotIndex,
  ShotKey,
} from "../contracts.js";

export const PHOTO_STATUSES = ["connected", "processing", "done", "error"] as const;
export type PhotoStatus = (typeof PHOTO_STATUSES)[number];

export const TARGET_PHOTO_STATUSES = ["processing", "done", "error"] as const;
export type TargetPhotoStatus = (typeof TARGET_PHOTO_STATUSES)[number];

export const VERDICTS = ["nice", "naughty"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const ERROR_CODES = [
  "NO_FACE",
  "INVALID_ANALYSIS",
  "ASSET_MISSING",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const PHOTO_STATUS_SET: ReadonlySet<string> = new Set(PHOTO_STATUSES);
const VERDICT_SET: ReadonlySet<string> = new Set(VERDICTS);
const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

export function isPhotoStatus(value: unknown): value is PhotoStatus {
  return typeof value === "string" && PHOTO_STATUS_SET.has(value);
}

export function isVerdict(value: unknown): value is Verdict {
  return typeof value === "string" && VERDICT_SET.has(value);
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

export interface FaceAnalysis {
  width: number;
  height: number;
  smileRatio: number;
  faces: Face[];
}

export interface StoredShot {
  analysis: FaceAnalysis;
  /** SHA-256 of the canonical, validated analysis JSON. */
  analysisHash: string;
}

/** Transitional storage shape: existing single-photo records remain readable. */
export interface PhotoSessionItem {
  photoId: string;
  schemaVersion?: 2;
  eventId?: string;
  shots?: Partial<Record<ShotKey, StoredShot>>;
  /** DynamoDB string set; omit until the first receipt, never store an empty set. */
  receivedShots?: Set<ShotKey>;
  smileRatio?: number;
  finalKey?: string;
  leaseToken?: string;
  /** Unix epoch seconds, unlike updatedAt (milliseconds). */
  leaseExpiresAt?: number;
  connectionId?: string;
  status: PhotoStatus;
  analysis?: FaceAnalysis;
  verdict?: Verdict;
  errorCode?: ErrorCode;
  error?: string;
  updatedAt?: number;
  ttl: number;
}

/** Required schema-2 fields; no overwritable top-level single-photo analysis. */
export interface ThreeShotSessionItem extends PhotoSessionItem {
  schemaVersion: 2;
  eventId: string;
  shots: Partial<Record<ShotKey, StoredShot>>;
  analysis?: never;
}

/** Unversioned merged protocol retained only during the ordered source migration. */
export interface LegacyKioskDoneMessage {
  status: "done";
  key: string;
  verdict: Verdict;
}

export interface LegacyKioskErrorMessage {
  status: "error";
  code: ErrorCode;
  message: string;
}

export type LegacyKioskMessage = LegacyKioskDoneMessage | LegacyKioskErrorMessage;

export interface AwsSendClient {
  send(command: any): Promise<any>;
}

export type DdbSendClient = AwsSendClient;
export type WsSendClient = AwsSendClient;
export type S3SendClient = AwsSendClient;

export type SetStatusTransition =
  | { status: "processing" }
  | { status: "done"; verdict: Verdict }
  | { status: "error"; errorCode: ErrorCode; errorMessage: string };

export type SetStatusOptions = SetStatusTransition & {
  tableName: string;
  photoId: string;
  client?: DdbSendClient;
  nowMs?: number;
  leaseToken?: string;
  finalKey?: string;
};

export type SetStatusResult =
  | { updated: true; status: TargetPhotoStatus }
  | { updated: false; reason: "conflict"; currentStatus?: PhotoStatus };

export interface NotifyKioskOptions {
  tableName: string;
  wsEndpoint: string;
  photoId: string;
  message: KioskMessage | LegacyKioskMessage;
  /** Resume must still belong to this connection at the final delivery read. */
  expectedConnectionId?: string;
  nowMs?: number;
  ddbClient?: DdbSendClient;
  wsClient?: WsSendClient;
}

export type NotifyKioskResult =
  | { delivered: true; connectionId: string }
  | { delivered: false; reason: "no_connection" | "gone" };
