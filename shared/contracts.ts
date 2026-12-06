/**
 * Browser-safe three-capture wire contracts. Import these DTOs with `import type`.
 * No backend clients, Node APIs, or AWS runtime modules belong in this entry point.
 */
import type {
  ErrorCode,
  FaceAnalysis,
  LegacyKioskDoneMessage,
  LegacyKioskErrorMessage,
  Verdict,
} from "./lib/types.js";

export type { Face, FaceBox, Point } from "./hat-math/types.js";
export type { ErrorCode, FaceAnalysis, PhotoStatus, Verdict } from "./lib/types.js";

export type ShotIndex = 1 | 2 | 3;
export type ShotKey = "1" | "2" | "3";

export interface PresignRequest {
  /** Lowercase UUID v4 for the entire three-capture session. */
  photoId: string;
  index: ShotIndex;
  eventId: string;
  /** Analysis of the exact mirrored JPEG retained for this upload and its retries. */
  analysis: FaceAnalysis;
  /** Seconds: default 180, range 60–300, bounded by remaining session lifetime. */
  expiresIn?: number;
}

export interface PresignResponse {
  uploadUrl: string;
  key: string;
  expiresIn: number;
  /** Absent for shots 1–2; required for shot 3 and based on the three-shot mean. */
  verdict?: Verdict;
  headers: {
    "Content-Type": "image/jpeg";
    "If-None-Match": "*";
  };
}

export type KioskDoneMessage = LegacyKioskDoneMessage & { schemaVersion: 2 };
export type KioskErrorMessage = LegacyKioskErrorMessage & { schemaVersion: 2 };
export type KioskMessage = KioskDoneMessage | KioskErrorMessage;

export interface ResumeRequest {
  action: "resume";
  photoId: string;
}

/** Conflict codes are HTTP-only; they are not processor terminal error codes. */
export type PresignErrorCode = ErrorCode | "ANALYSIS_CONFLICT" | "SESSION_UNAVAILABLE";
