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

export interface Point {
  x: number;
  y: number;
}

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Face {
  box: FaceBox;
  confidence: number;
  leftEye: Point;
  rightEye: Point;
  nose: Point;
  mouthLeft: Point;
  mouthRight: Point;
}

export interface FaceAnalysis {
  width: number;
  height: number;
  smileRatio: number;
  faces: Face[];
}

export interface PhotoSessionItem {
  photoId: string;
  connectionId?: string;
  status: PhotoStatus;
  analysis?: FaceAnalysis;
  verdict?: Verdict;
  errorCode?: ErrorCode;
  error?: string;
  updatedAt?: number;
  ttl: number;
}

export interface KioskDoneMessage {
  status: "done";
  key: string;
  verdict: Verdict;
}

export interface KioskErrorMessage {
  status: "error";
  code: ErrorCode;
  message: string;
}

export type KioskMessage = KioskDoneMessage | KioskErrorMessage;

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
};

export type SetStatusResult =
  | { updated: true; status: TargetPhotoStatus }
  | { updated: false; reason: "conflict"; currentStatus?: PhotoStatus };

export interface NotifyKioskOptions {
  tableName: string;
  wsEndpoint: string;
  photoId: string;
  message: KioskMessage;
  ddbClient?: DdbSendClient;
  wsClient?: WsSendClient;
}

export type NotifyKioskResult =
  | { delivered: true; connectionId: string }
  | { delivered: false; reason: "no_connection" | "gone" };
