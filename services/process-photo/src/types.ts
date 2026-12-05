import type { Face } from '../../../shared/hat-math/index.js';
import type { ComposeAssets, Verdict } from './compose/index.js';

export type { Face, Verdict };

export type PhotoStatus = 'connected' | 'processing' | 'done' | 'error';

export type ProcessingErrorCode =
  | 'NO_FACE'
  | 'INVALID_ANALYSIS'
  | 'ASSET_MISSING'
  | 'INTERNAL';

export interface EncodedJpegResult {
  jpegBuffer: Buffer;
  width: number;
  height: number;
  encodeMs: number;
}

export interface PipelineInput {
  /** Auto-oriented photo buffer in the coordinate space of `faces`. */
  image: Buffer;
  /** Detected faces whose coordinates match `image`. */
  faces: readonly Face[];
  /** Classification verdict selecting the overlay frame. */
  verdict: Verdict;
  /** Pre-loaded compose assets; when omitted, `bucket` (and optional `eventId`) are used. */
  assets?: ComposeAssets;
  /** S3 bucket for loading compose assets if `assets` is omitted. */
  bucket?: string;
  /** Event identifier for frame asset lookup (defaults to `'default'`). */
  eventId?: string;
  /** JPEG output quality (1..100, default 90). */
  jpegQuality?: number;
}

export interface PipelineTimings {
  assetsMs: number;
  hatsMs: number;
  frameMs: number;
  encodeMs: number;
  totalMs: number;
}

export interface PipelineResult {
  jpegBuffer: Buffer;
  verdict: Verdict;
  width: number;
  height: number;
  outputBytes: number;
  timings: PipelineTimings;
}

export type PipelineRunner = (input: PipelineInput) => Promise<PipelineResult>;

/** Typed processing error carrying canonical v2 WebSocket/DynamoDB error codes. */
export class ProcessingError extends Error {
  readonly code: ProcessingErrorCode;
  readonly stage: string;

  constructor(
    code: ProcessingErrorCode,
    message: string,
    stage = 'pipeline',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ProcessingError';
    this.code = code;
    this.stage = stage;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PhotoSessionRecord {
  photoId: string;
  connectionId?: string;
  status: PhotoStatus;
  eventId?: string;
  bgId?: string;
  frameId?: string;
  /** Number of raw shots received so far (atomic counter, finalize at SHOT_COUNT). */
  shotsReceived?: number;
  error?: string;
  createdAt?: number;
  updatedAt?: number;
  ttl?: number;
}

export type WebSocketDoneMessage = {
  status: 'done';
  key: string;
};

export type WebSocketErrorMessage = {
  status: 'error';
  message: string;
};

export type WebSocketMessage = WebSocketDoneMessage | WebSocketErrorMessage;

export interface ServiceConfig {
  bucketName: string;
  tableName: string;
  wsEndpoint: string;
  bedrockRegion: string;
  bedrockModelId: string;
  defaultEventId: string;
}

export interface SlotInput {
  /** Subtle background image buffer for this slot. */
  backgroundBuffer: Buffer;
  /** Transparent background-removed cutout for this slot. */
  cutoutBuffer: Buffer;
}
