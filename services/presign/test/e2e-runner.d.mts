import type { FaceAnalysis, Verdict } from "../../../shared/lib/types.js";

export function buildFixtureAnalysis(
  width: number,
  height: number,
  overrides?: Partial<FaceAnalysis>,
): FaceAnalysis;

export interface ExecuteE2EOptions {
  wsUrl?: string;
  presignUrl?: string;
  cfDomain?: string;
  imagePath?: string;
  imageBytes?: Buffer;
  analysis?: FaceAnalysis;
  timeoutMs?: unknown;
  log?: (msg: string) => void;
  errLog?: (msg: string) => void;
}

export interface ExecuteE2EResult {
  photoId: string;
  key: string;
  verdict: Verdict;
  timings: {
    start: number;
    connected?: number;
    presigned?: number;
    uploaded?: number;
    resultReceived?: number;
    processingComplete?: number;
    end: number;
  };
}

export function executeE2E(
  options?: ExecuteE2EOptions,
): Promise<ExecuteE2EResult>;

export interface ExecuteNegativeCasesOptions {
  wsUrl?: string;
  presignUrl?: string;
  expiredPhotoId?: string;
  timeoutMs?: unknown;
  log?: (msg: string) => void;
}

export interface ExecuteNegativeCasesResult {
  passed: number;
  durationMs: number;
  results: Array<{
    name: string;
    status: number;
    code: string;
    message: string;
  }>;
}

export function executeNegativeCases(
  options?: ExecuteNegativeCasesOptions,
): Promise<ExecuteNegativeCasesResult>;
