export type PhotoStatus = 'connected' | 'processing' | 'done' | 'error';

export type ProcessingErrorCode =
  | 'NO_FACE'
  | 'INVALID_ANALYSIS'
  | 'ASSET_MISSING'
  | 'INTERNAL';

export type Verdict = 'nice' | 'naughty';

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
