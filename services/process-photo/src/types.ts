import type { ComposeAssets, Verdict } from './compose/index.js';

export type PhotoStatus = 'connected' | 'processing' | 'done' | 'error';

export type ProcessingErrorCode =
  | 'NO_FACE'
  | 'INVALID_ANALYSIS'
  | 'ASSET_MISSING'
  | 'INTERNAL';

export type { Verdict };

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
  /** Classification verdict selecting the overlay frame and S3 metadata. */
  verdict: Verdict;
  /** Optional lowercase UUID v4 photoId; when set, uploads `final/{photoId}.jpg` to S3. */
  photoId?: string;
  /** Pre-loaded compose assets; when omitted, `bucket` (and optional `eventId`) are used. */
  assets?: ComposeAssets;
  /** S3 bucket for loading compose assets and/or uploading `final/{photoId}.jpg`. */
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
  uploadMs?: number;
  totalMs: number;
}

export interface PipelineResult {
  finalKey?: string;
  jpegBuffer: Buffer;
  verdict: Verdict;
  width: number;
  height: number;
  outputBytes: number;
  timings: PipelineTimings;
}

export type PipelineRunner = (input: PipelineInput) => Promise<PipelineResult>;

/** 2D pixel coordinate with origin (0, 0) at top-left (+x right, +y down). */
export interface Point {
  x: number;
  y: number;
}

/** Alias matching scoring contract naming. */
export type Point2D = Point;

/** Axis-aligned face bounding box in pixel coordinates. */
export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Alias matching scoring contract naming. */
export type BoundingBox = FaceBox;

/**
 * Detected face in pixel coordinates of the image it was analyzed on.
 * Left/right refer to left/right as seen in the image (viewer perspective).
 */
export interface Face {
  box: FaceBox;
  confidence: number;
  leftEye: Point;
  rightEye: Point;
  nose: Point;
  mouthLeft: Point;
  mouthRight: Point;
}

/** Face detection and smile scoring payload stored in DynamoDB for v2 processing. */
export interface FaceAnalysis {
  width: number;
  height: number;
  smileRatio?: number;
  faces: Face[];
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
  analysis?: FaceAnalysis;
  verdict?: Verdict;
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

/** Output of Sharp EXIF auto-orientation and landmark coordinate alignment. */
export interface NormalizedPhotoResult {
  /** Image buffer oriented upright (original buffer when no EXIF transform is needed, lossless PNG otherwise). */
  buffer: Buffer;
  /** Width in pixels after EXIF auto-orientation. */
  width: number;
  /** Height in pixels after EXIF auto-orientation. */
  height: number;
  /** Detected input format from Sharp metadata (e.g. 'jpeg', 'png', 'webp'). */
  inputFormat: string;
  /** Original EXIF orientation tag (1..8) if present on the raw image. */
  orientation?: number;
  /** Deep-cloned faces scaled to match the normalized (width, height) pixel space. */
  faces: Face[];
  /** True when analysis dimensions differed from normalized dimensions. */
  landmarksScaled: boolean;
  /** Horizontal scale factor applied to landmarks (1 when dimensions match). */
  scaleX: number;
  /** Vertical scale factor applied to landmarks (1 when dimensions match). */
  scaleY: number;
}

/** Typed processing error carrying canonical v2 WebSocket error codes. */
export class ProcessingError extends Error {
  readonly code: ProcessingErrorCode;
  readonly stage: string;

  constructor(
    code: ProcessingErrorCode,
    message: string,
    stage = 'handler',
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ProcessingError';
    this.code = code;
    this.stage = stage;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
