# Shared contracts (v2)

This document defines the shared contracts between the kiosk frontend, backend Lambdas, and infrastructure for `arcus-photobooth-system` (X-Mas Edition).

---

## 1. S3 keys and object layout

Every guest session uploads one 3:4 portrait photo identified by a lowercase UUID v4 `photoId`.

| Prefix | Pattern | Purpose | Written by | Read by |
|---|---|---|---|---|
| Raw photo | `raw/{photoId}.jpg` | Original captured still | Kiosk (direct presigned PUT) | `process-photo`, `process-photo-stub` |
| Final photo | `final/{photoId}.jpg` | Composited 1200x1600 JPEG | `process-photo`, `process-photo-stub` | CloudFront, Kiosk, Admin `/print` |
| Verdict frames | `assets/frames/{eventId}/nice.png`, `assets/frames/{eventId}/naughty.png` | 1200x1600 transparent PNG frames | Asset upload | `process-photo` |
| Hat asset | `assets/hats/santa.png` | Transparent Santa hat PNG (818x671) | Asset upload | `process-photo` |

### Final object headers and metadata
Writes to `final/{photoId}.jpg` must set these headers and metadata fields:

- `ContentType`: `image/jpeg`
- `CacheControl`: `public, max-age=86400`
- `Metadata.verdict`: `nice` or `naughty` (stored as `x-amz-meta-verdict` and read case-insensitively by `/print`)

When the dev stub copies `raw/{photoId}.jpg` to `final/{photoId}.jpg`, it must pass `MetadataDirective: "REPLACE"` so `ContentType`, `CacheControl`, and `Metadata.verdict` are written explicitly.

### Infinite-loop safety rule
The S3 event notification filter must match prefix `raw/` and suffix `.jpg`. Both `process-photo` and `process-photo-stub` also reject any key that does not match `^raw/{lowercase-uuid-v4}\.jpg$`.

---

## 2. DynamoDB table and state machine

The table name comes from `TABLE_NAME` (for example, `arcus-photobooth-sessions-dev`). A Global Secondary Index named in `CONNECTION_INDEX_NAME` indexes `connectionId` for `$disconnect` reverse lookup.

### Item schema

| Attribute | Type | Key | Description |
|---|---|---|---|
| `photoId` | String (`S`) | Partition key | Lowercase UUID v4 identifying one photo session |
| `connectionId` | String (`S`) | GSI partition key | Active API Gateway WebSocket connection ID |
| `status` | String (`S`) | Attribute | `connected`, `processing`, `done`, or `error` |
| `analysis` | Map (`M`) | Attribute | Validated face analysis payload `{ width, height, smileRatio, faces }` |
| `verdict` | String (`S`) | Attribute | `nice` or `naughty`, derived by `presign` via `verdictFor` |
| `errorCode` | String (`S`) | Attribute | Canonical error code when `status` is `error` |
| `error` | String (`S`) | Attribute | Human-readable error detail when `status` is `error` |
| `updatedAt` | Number (`N`) | Attribute | Unix timestamp in milliseconds |
| `ttl` | Number (`N`) | TTL attribute | Unix timestamp in seconds, set to 1 hour after connect |

### State transitions (`shared/lib`)
DynamoDB TTL expiration is asynchronous, so every conditional write checks `#ttl >= :now`.

| Writer | Target state | Required prior state | Condition and behavior |
|---|---|---|---|
| `ws-connect` | `connected` | Missing or unexpired item | Sets `connectionId` and `ttl`, preserves existing `status` with `if_not_exists` |
| `ws-disconnect` | Unchanged | Matching `connectionId` | Removes `connectionId` only; keeps session status and verdict |
| `presign` | `connected` | `connected`, unexpired | Atomic `UpdateItem` stores `analysis`, `verdict`, and `updatedAt`; retries while `connected` are allowed |
| `setStatus` | `processing` | `connected` or `processing`, unexpired | Idempotent for S3 at-least-once retries; rejected from terminal `done` or `error` |
| `setStatus` | `done` | `processing`, unexpired | Sets `status = "done"` and `verdict`, removes `error` and `errorCode` |
| `setStatus` | `error` | `connected` or `processing`, unexpired | Sets `status = "error"`, `errorCode`, and `error`; never overwrites `done` or an existing `error` |

---

## 3. Presign HTTP API (`services/presign`)

### Request
- Method: `POST` (plus `OPTIONS` for CORS preflight)
- Header: `Content-Type: application/json`
- Maximum decoded UTF-8 body size: `32768` bytes (`413` if exceeded)
- Allowed body fields: `photoId`, `analysis`, and optional `expiresIn` (integer `60` to `300`, default `180`)

```json
{
	"photoId": "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
	"analysis": {
		"width": 896,
		"height": 1200,
		"smileRatio": 1.06,
		"faces": [
			{
				"box": { "x": 360, "y": 262, "width": 196, "height": 250 },
				"confidence": 0.99,
				"leftEye": { "x": 411, "y": 374 },
				"rightEye": { "x": 493, "y": 365 },
				"nose": { "x": 459, "y": 416 },
				"mouthLeft": { "x": 420, "y": 456 },
				"mouthRight": { "x": 507, "y": 446 }
			}
		]
	}
}
```

### Validation rules
1. `photoId` must be a lowercase UUID v4.
2. `analysis.width` and `analysis.height` must be finite integers in `[1, 16384]`.
3. `analysis.faces` must be an array with length `1` to `20`. Zero faces returns HTTP `400` with `code: "NO_FACE"`. More than `20` faces returns HTTP `400` with `code: "INVALID_ANALYSIS"`.
4. Each face must have finite `confidence` in `[0, 1]`, finite `box` with `width > 0` and `height > 0` that intersects the image (`box.x < width`, `box.y < height`, `box.x + box.width > 0`, `box.y + box.height > 0`), all five landmarks (`leftEye`, `rightEye`, `nose`, `mouthLeft`, `mouthRight`) finite with `0 <= x <= width` and `0 <= y <= height`, and non-zero eye distance (`leftEye` and `rightEye` must not coincide). Bounding boxes may slightly overhang image edges when all five landmarks lie inside the image.
5. `analysis.smileRatio` must be a finite number in `[0, 5]` and produce a non-null `verdict` from `verdictFor`.
6. The DynamoDB item for `photoId` must exist, have `ttl >= now`, and have `status === "connected"`. A missing, expired, or non-`connected` item returns HTTP `400` with `code: "INVALID_ANALYSIS"`.

### Success response (`200`)
The S3 presigner runs with `requestChecksumCalculation: "WHEN_REQUIRED"` and `signableHeaders: new Set(["content-type", "host"])`.

```json
{
	"uploadUrl": "https://bucket.s3.region.amazonaws.com/raw/{photoId}.jpg?...",
	"key": "raw/{photoId}.jpg",
	"verdict": "nice",
	"expiresIn": 180,
	"headers": {
		"Content-Type": "image/jpeg"
	}
}
```

### Error response (`400`, `405`, `413`, `415`, `500`)
All non-2xx JSON responses use `{ code, message }`:

```json
{
	"code": "NO_FACE",
	"message": "Analysis must contain at least one face"
}
```

---

## 4. WebSocket realtime protocol and delivery

### Connection URL
```text
wss://{api-id}.execute-api.{region}.amazonaws.com/{stage}?photoId={photoId}
```

### Outbound messages (`notifyKiosk` -> kiosk)
`notifyKiosk` reads the latest `connectionId` from DynamoDB at send time so mid-session kiosk reconnects still receive the result. It treats a missing `connectionId` or `GoneException` (HTTP 410) as a clean no-op.

Processing completed:
```json
{
	"status": "done",
	"key": "final/{photoId}.jpg",
	"verdict": "nice"
}
```

Processing failed:
```json
{
	"status": "error",
	"code": "INVALID_ANALYSIS",
	"message": "Human readable error description"
}
```

Canonical error codes: `NO_FACE`, `INVALID_ANALYSIS`, `ASSET_MISSING`, `INTERNAL`.

### Final image delivery
The kiosk builds the public CloudFront URL from the `key` field:
```text
https://{CLOUDFRONT_DOMAIN}/final/{photoId}.jpg
```

---

## 4b. Environment variables and Lambda packaging

| Variable | Description | Used in |
|---|---|---|
| `BUCKET_NAME` | S3 photobooth bucket name | `presign`, `process-photo`, `process-photo-stub`, kiosk `/print` |
| `TABLE_NAME` | DynamoDB sessions table name | `ws-connect`, `ws-disconnect`, `presign`, `process-photo`, `process-photo-stub` |
| `CONNECTION_INDEX_NAME` | DynamoDB GSI name on `connectionId` | `ws-disconnect` |
| `WS_ENDPOINT` | API Gateway WebSocket management URL (`https://...` or `wss://...`) | `process-photo`, `process-photo-stub` |
| `ALLOWED_ORIGIN` | Allowed browser origin for presign CORS | `presign` |
| `DEFAULT_EVENT_ID` | Default event ID for frame assets (`default`) | `process-photo` |
| `STUB_DELAY_MS` | Artificial delay in milliseconds for dev stub (default `2000`) | `process-photo-stub` |
| `CLOUDFRONT_DOMAIN` | CloudFront distribution domain | Kiosk (`NEXT_PUBLIC_CLOUDFRONT_DOMAIN`), E2E test script |

### Lambda build convention
Shared modules (`shared/lib`, `shared/hat-math`, `shared/scoring`) are authored in TypeScript. Each Lambda service that imports them (`services/presign`, `services/process-photo-stub`, `services/process-photo`) compiles into a self-contained `dist/index.mjs` bundle with `esbuild --bundle --platform=node --target=node20 --format=esm --external:@aws-sdk/*` so deployment zips have no parent-directory imports and require no TypeScript loader on AWS Lambda Node 20.

---

## 5. Face Object (v2, proposed. Confirm with the team)

Produced by the kiosk detector (`apps/kiosk/lib/vision`), sent inside `analysis.faces`, and consumed by
`shared/scoring` and `shared/hat-math`. TypeScript source: `shared/hat-math/types.ts`.

```ts
type Point = { x: number; y: number };
type Face = {
  box: { x: number; y: number; width: number; height: number };
  confidence: number;            // 0..1
  leftEye: Point;  rightEye: Point;
  nose: Point;
  mouthLeft: Point; mouthRight: Point;
};
```

- Coordinates are **pixels of the image the face was detected on** (for the photo: the uploaded 3:4 still).
- **Left/right mean as seen in the image**, so on an upright face `leftEye.x < rightEye.x`.
  YuNet reports landmarks from the subject's point of view (its "right eye" is on the image left), so the
  detector must remap them.
- Live detection returns faces in **raw (unmirrored) video pixels**. The live overlay mirrors them with
  `mirrorFace()` because the preview is shown mirrored. The captured still is mirrored *before* detection, so
  its landmarks already match the uploaded JPEG.

---

## 6. Hat Placement (`shared/hat-math`)

`computeHatTransform(face)` returns `{ cx, cy, width, rotationRad, rotationDeg }` or `null` (skip the face).
The kiosk canvas preview and the processing Lambda (Sharp) both call it, so they always agree.
All constants live in `shared/hat-math/hat-config.ts`.

Let `L`, `R` be the eye centres, `M = (L + R) / 2`, `d = |R − L|`, and `e = (R − L) / d` the unit vector along the eye line.

| Quantity | Rule | Constant (default) |
|---|---|---|
| Rotation | `θ = atan2(R.y − L.y, R.x − L.x)`, clockwise-positive in y-down pixels. The same sign works for canvas `rotate(rad)` and Sharp `rotate(deg)`. | none |
| Up direction | `u = (sin θ, −cos θ)` | none |
| Effective eye distance | `d' = max(d, box.width × boxWidthToEyeDistance)`, so turned heads don't shrink the hat | `0.42` |
| Width | `width = widthPerEyeDistance × d'` (height follows the hat PNG's aspect ratio) | `2.6` |
| Yaw proxy | `yaw = dot(nose − M, e) / d`, clamped to `±maxYaw` | `maxYaw = 0.6` |
| Brim anchor | `(cx, cy) = M + u · brimOffsetPerEyeDistance · d' − e · yawShift · yaw · d'`. The sideways term moves the hat toward the back of a turned head. | `1.15`, `1.5` |
| Anchor in the PNG | point `(anchor.x × W, anchor.y × H)` of the hat image is placed on `(cx, cy)` | `{ x: 0.5, y: 0.86 }` |
| Unusable face | missing or non-finite eyes, or `d < minEyeDistancePx`, returns `null` | `8` |

Drawing:

- **Canvas:** `translate(cx, cy)`, `rotate(rotationRad)`, then `drawImage(hat, ...hatDrawRect(size))`.
- **Sharp:** `resize(width, height)` in its own pipeline (Sharp always rotates *before* resizing within one pipeline), then
  `rotate(rotationDeg, transparent background)`, read the rotated size back, and paste at `rotatedTopLeft(t, size, rotatedSize)`.
  Hats that extend past the image edge are cropped to the visible part before compositing.

Hat asset: `assets/hats/santa.png` (818×671, transparent), with the fur brim centred along the bottom. Frames are 1200×1600 transparent PNGs.

---

## 7. Smile Scoring (`shared/scoring`)

`computeSmileRatio(face)` measures relative smile width in pixel coordinates, and `aggregateRatio(faces)` combines ratios across pose-usable faces. Both are pure TypeScript functions with no browser, DOM, AWS SDK, or Lambda runtime dependencies.

### Input contracts

- `computeSmileRatio` accepts `SmileLandmarks`: eyes and mouth corners are required; nose, box, and confidence are optional. It measures smile width without filtering pose.
- `checkTurnedFace` and `isFaceTurned` accept `TurnedFaceLandmarks`: both eyes and the nose are required; box and confidence are optional.
- `evaluateFace`, `evaluateFaces`, and `aggregateRatio` require `PoseLandmarks`: both eyes, both mouth corners, and the nose. Every full `Face` satisfies this contract.
- `FaceEvaluation<TFace>` preserves the supplied landmark shape and object reference; it does not invent a box or confidence for minimal inputs.
- Migration from the earlier aggregation API: callers typed as `SmileLandmarks[]` must supply and validate nose landmarks before pose-aware aggregation. Four-landmark inputs remain supported by `computeSmileRatio` only. Untyped malformed inputs are rejected as unusable at runtime.

### Turned-face filtering

`checkTurnedFace` measures the Euclidean nose-to-eye-midpoint distance divided by eye distance. A ratio strictly greater than the configured threshold is unusable (`face_turned_too_far`); equality is usable. The geometry is invariant to roll, uniform scale, translation, and reflection. Invalid geometry and zero eye distance are unusable with separate reason codes.

`DEFAULT_TURNED_FACE_THRESHOLD` is **0.75, an uncalibrated placeholder**. This is a geometric heuristic, not a measured head-pose angle. Real-photo calibration and live kiosk integration remain separate work; the existing three-shot handler is unchanged.

### Smile ratio formula

```text
smileRatio = distance(mouthLeft, mouthRight) / distance(leftEye, rightEye)
```

where `mouthLeft` and `mouthRight` are the left and right mouth corners (as seen in the image), `leftEye` and `rightEye` are the left and right eye centres, and `distance(A, B)` is Euclidean distance in pixels:

```text
distance(A, B) = sqrt((Bx - Ax)^2 + (By - Ay)^2)
```

- **Coordinates and units**: All landmark coordinates are expressed in pixels. Because both the numerator (mouth corner distance) and denominator (eye distance) share the same pixel unit, `smileRatio` is **dimensionless**.
- **Relative measurement**: Dividing by `distance(leftEye, rightEye)` normalizes for camera distance and image scale, so `smileRatio` represents relative mouth width rather than absolute mouth size.
- **Invalid or unusable measurements**: Faces with missing landmarks, non-finite coordinates, invalid `Face` structure, or zero/non-positive eye distance return `null` instead of producing a misleading ratio.

### Multi-face aggregation

```text
aggregateRatio = sum(usableFaceRatios) / numberOfUsableFaces
```

- Uses the **arithmetic mean** across faces for which `evaluateFace(face).isUsable` is true: both smile geometry and pose must be usable.
- Invalid or unusable faces are excluded from both the sum and the denominator (never treated as `0`).
- Empty inputs or arrays with zero usable faces return `null`.
