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

When `process-photo-stub` copies `raw/{photoId}.jpg` to `final/{photoId}.jpg`, it passes `MetadataDirective: "REPLACE"` so `ContentType`, `CacheControl`, and `Metadata.verdict` are written explicitly.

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
| `ws-connect` | `connected` | Missing or unexpired item | Sets `connectionId` and `ttl`, and preserves existing `status` with `if_not_exists`. |
| `ws-disconnect` | Unchanged | Matching `connectionId` | Removes `connectionId` only and keeps session status and verdict. |
| `presign` | `connected` | `connected`, unexpired | Atomic `UpdateItem` stores `analysis`, `verdict`, and `updatedAt`. Retries while `connected` are allowed. |
| `setStatus` | `processing` | `connected` or `processing`, unexpired | Idempotent for S3 at-least-once retries. Rejected from terminal `done` or `error`. |
| `setStatus` | `done` | `processing`, unexpired | Sets `status = "done"` and `verdict`, and removes `error` and `errorCode`. |
| `setStatus` | `error` | `connected` or `processing`, unexpired | Sets `status = "error"`, `errorCode`, and `error`. Never overwrites `done` or an existing `error`. |

---

## 3. Presign HTTP API (`services/presign`)

### Request

Send an HTTP request with these properties:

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

`services/presign` enforces these rules before writing to DynamoDB or signing an upload URL:

1. `photoId` must be a lowercase UUID v4.
2. `analysis.width` and `analysis.height` must be finite integers in `[1, 16384]`.
3. `analysis.faces` must be an array with length `1` to `20`. Zero faces returns HTTP `400` with `code: "NO_FACE"`. More than `20` faces returns HTTP `400` with `code: "INVALID_ANALYSIS"`.
4. Each face must have finite `confidence` in `[0, 1]` and a finite `box` with `width > 0` and `height > 0`. The box must intersect the image (`box.x < width`, `box.y < height`, `box.x + box.width > 0`, and `box.y + box.height > 0`) and stay within the bounded overhang limits (`box.width <= 1.5 * width`, `box.height <= 1.5 * height`, `box.x >= -0.5 * width`, `box.y >= -0.5 * height`, `box.x + box.width <= 1.5 * width`, and `box.y + box.height <= 1.5 * height`). All five landmarks (`leftEye`, `rightEye`, `nose`, `mouthLeft`, and `mouthRight`) must be finite and inside `[0, width]` by `[0, height]`, and `leftEye` and `rightEye` must not coincide.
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

All non-2xx JSON responses use `{ code, message }`.

```json
{
  "code": "NO_FACE",
  "message": "Analysis must contain at least one face"
}
```

---

## 4. WebSocket realtime protocol, delivery, and runtime configuration

### Connection URL

```text
wss://{api-id}.execute-api.{region}.amazonaws.com/{stage}?photoId={photoId}
```

### Outbound messages

`notifyKiosk` in `shared/lib` sends JSON notifications to the kiosk over API Gateway WebSocket. It reads the latest `connectionId` from DynamoDB with `ConsistentRead: true` at send time so mid-session kiosk reconnects still receive the result. It treats a missing `connectionId` or `GoneException` (HTTP 410) as a clean no-op.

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

Canonical error codes are `NO_FACE`, `INVALID_ANALYSIS`, `ASSET_MISSING`, and `INTERNAL`.

### Final image delivery

The kiosk builds the public CloudFront URL from the `key` field:

```text
https://{CLOUDFRONT_DOMAIN}/final/{photoId}.jpg
```

### Environment variables

| Variable | Description | Used in |
|---|---|---|
| `BUCKET_NAME` | S3 photobooth bucket name. `process-photo-stub` also validates each S3 event bucket against this value via `requireEnv("BUCKET_NAME")`. | `presign`, `process-photo`, `process-photo-stub`, kiosk `/print` |
| `TABLE_NAME` | DynamoDB sessions table name | `ws-connect`, `ws-disconnect`, `presign`, `process-photo`, `process-photo-stub` |
| `CONNECTION_INDEX_NAME` | DynamoDB GSI name on `connectionId` | `ws-disconnect` |
| `WS_ENDPOINT` | API Gateway WebSocket management URL (`https://...` or `wss://...`) | `process-photo`, `process-photo-stub` |
| `ALLOWED_ORIGIN` | Allowed browser origin for presign CORS | `presign` |
| `DEFAULT_EVENT_ID` | Default event ID for frame assets (`default`) | `process-photo` |
| `STUB_DELAY_MS` | Artificial delay in milliseconds for `process-photo-stub` (default `2000`) | `process-photo-stub` |
| `CLOUDFRONT_DOMAIN` | CloudFront distribution domain | Kiosk (`NEXT_PUBLIC_CLOUDFRONT_DOMAIN`), E2E test script |

### Lambda build convention

Shared modules (`shared/lib`, `shared/hat-math`, and `shared/scoring`) are authored in TypeScript. Each TypeScript Lambda service (`services/presign`, `services/process-photo-stub`, and `services/process-photo`) compiles into a self-contained `dist/index.mjs` bundle with `esbuild --bundle --platform=node --target=node20 --format=esm --external:@aws-sdk/*` so deployment zips have no parent-directory imports and require no TypeScript loader on AWS Lambda Node 20.

`services/process-photo` also passes `--external:sharp --external:dotenv` in addition to `--external:@aws-sdk/*` so native Sharp binaries stay outside the bundle and are packaged separately for Linux by `services/process-photo/scripts/package-lambda.sh`.

Because `shared/lib` imports `@aws-sdk/*` and the repository has no root workspace hoisting, run `cd shared/lib && npm ci` on a fresh checkout before running `typecheck` or `test` in services that import `shared/lib`.

---

## 5. Face object

The kiosk detector (`apps/kiosk/lib/vision`) produces face objects, sends them inside `analysis.faces`, and shares them with `shared/scoring` and `shared/hat-math`. The canonical TypeScript definition lives in `shared/hat-math/types.ts`.

```ts
type Point = { x: number; y: number };
type Face = {
  box: { x: number; y: number; width: number; height: number };
  confidence: number; // 0..1
  leftEye: Point;
  rightEye: Point;
  nose: Point;
  mouthLeft: Point;
  mouthRight: Point;
};
```

Coordinate and mirroring rules:

- Coordinates are pixels of the image the face was detected on. For the uploaded photo, coordinates match the uploaded 3:4 still.
- Left and right mean as seen in the image, so on an upright face `leftEye.x < rightEye.x`. YuNet reports landmarks from the subject's point of view (its right eye is on the image left), so the detector must remap them.
- Live detection returns faces in raw (unmirrored) video pixels. The live overlay mirrors them with `mirrorFace()` because the preview is shown mirrored. The captured still is mirrored before detection, so its landmarks already match the uploaded JPEG.

---

## 6. Hat placement (`shared/hat-math`)

`computeHatTransform(face)` returns `{ cx, cy, width, rotationRad, rotationDeg }` or `null` when a face should be skipped. Both the kiosk canvas preview and `services/process-photo` (Sharp) call it so they always agree. All constants live in `shared/hat-math/hat-config.ts`.

Let `L` and `R` be the eye centers, `M = (L + R) / 2`, `d = |R - L|`, and `e = (R - L) / d` be the unit vector along the eye line.

| Quantity | Rule | Constant (default) |
|---|---|---|
| Rotation | `theta = atan2(R.y - L.y, R.x - L.x)`, clockwise-positive in y-down pixels. The same sign works for canvas `rotate(rad)` and Sharp `rotate(deg)`. | none |
| Up direction | `u = (sin theta, -cos theta)` | none |
| Effective eye distance | `d' = max(d, box.width * boxWidthToEyeDistance)`, so turned heads do not shrink the hat | `0.42` |
| Width | `width = widthPerEyeDistance * d'` (height follows the hat PNG aspect ratio) | `2.6` |
| Yaw proxy | `yaw = dot(nose - M, e) / d`, clamped to `[-maxYaw, maxYaw]` | `maxYaw = 0.6` |
| Brim anchor | `(cx, cy) = M + u * brimOffsetPerEyeDistance * d' - e * yawShift * yaw * d'`. The sideways term moves the hat toward the back of a turned head. | `1.15`, `1.5` |
| Anchor in the PNG | Point `(anchor.x * W, anchor.y * H)` of the hat image is placed on `(cx, cy)` | `{ x: 0.5, y: 0.86 }` |
| Unusable face | Missing or non-finite eyes, or `d < minEyeDistancePx`, returns `null` | `8` |

Drawing rules:

- Canvas calls `translate(cx, cy)`, calls `rotate(rotationRad)`, and then calls `drawImage(hat, ...hatDrawRect(size))`.
- Sharp calls `resize(width, height)` in its own pipeline (Sharp always rotates before resizing inside one pipeline), then calls `rotate(rotationDeg)` with a transparent background, reads the rotated size back, and composites at `rotatedTopLeft(t, size, rotatedSize)`. Hats that extend past the image edge are cropped to the visible area before compositing.

The hat asset at `assets/hats/santa.png` is an 818x671 transparent PNG with the fur brim centered along the bottom. Verdict frames are 1200x1600 transparent PNGs.

---

## 7. Smile scoring (`shared/scoring`)

`computeSmileRatio(face)` measures relative smile width in pixel coordinates, `aggregateRatio(faces)` combines ratios across pose-usable faces, and `verdictFor(ratio)` classifies a ratio into `"nice"` or `"naughty"`. All functions are pure TypeScript with no browser, DOM, AWS SDK, or Lambda runtime dependencies.

### Input contracts

Each function validates its own landmark requirements:

- `computeSmileRatio` accepts `SmileLandmarks` (eyes and mouth corners required, with nose, box, and confidence optional). It measures smile width without filtering pose.
- `checkTurnedFace` and `isFaceTurned` accept `TurnedFaceLandmarks` (both eyes and nose required, with box and confidence optional).
- `evaluateFace`, `evaluateFaces`, and `aggregateRatio` require `PoseLandmarks` (both eyes, both mouth corners, and nose). Every full `Face` satisfies this contract.
- `FaceEvaluation<TFace>` preserves the supplied landmark shape and object reference without inventing a box or confidence for minimal inputs.
- Callers migrating from earlier `SmileLandmarks[]` inputs must supply and validate nose landmarks before pose-aware aggregation. Four-landmark inputs remain supported by `computeSmileRatio` only. Untyped malformed inputs are rejected as unusable at runtime.

### Turned-face filtering

`checkTurnedFace` measures the Euclidean nose-to-eye-midpoint distance divided by eye distance. A ratio strictly greater than the configured threshold is unusable (`face_turned_too_far`). Equality is usable. The geometry is invariant to roll, uniform scale, translation, and reflection. Invalid geometry and zero eye distance return separate unusable reason codes.

`DEFAULT_TURNED_FACE_THRESHOLD` is `0.75`, an uncalibrated placeholder heuristic rather than a measured head-pose angle. Real-photo calibration and live kiosk integration remain separate work. `services/process-photo/src/index.ts` still runs the legacy v1 three-shot handler until it is wired to the v2 pipeline helpers (`services/process-photo/src/normalize.ts`, `services/process-photo/src/pipeline.ts`, and `saveFinalJpegToS3` in `services/process-photo/src/s3.ts`) and `shared/lib`.

### Smile ratio formula

```text
smileRatio = distance(mouthLeft, mouthRight) / distance(leftEye, rightEye)
```

In this formula, `mouthLeft` and `mouthRight` are the left and right mouth corners as seen in the image, `leftEye` and `rightEye` are the left and right eye centers, and `distance(A, B)` is Euclidean distance in pixels:

```text
distance(A, B) = sqrt((Bx - Ax)^2 + (By - Ay)^2)
```

Formula properties:

- All landmark coordinates are in pixels. Because both the numerator and denominator use pixel units, `smileRatio` is dimensionless.
- Dividing by `distance(leftEye, rightEye)` normalizes for camera distance and image scale, so `smileRatio` measures relative mouth width rather than absolute mouth size.
- Faces with missing landmarks, non-finite coordinates, invalid `Face` structure, or zero or negative eye distance return `null` instead of producing a misleading ratio.

### Multi-face aggregation

```text
aggregateRatio = sum(usableFaceRatios) / numberOfUsableFaces
```

Aggregation rules:

- `aggregateRatio` computes the arithmetic mean across faces where `evaluateFace(face).isUsable` is true (both smile geometry and pose are usable).
- Invalid or unusable faces are excluded from both the sum and the denominator and are never treated as `0`.
- Empty inputs or arrays with zero usable faces return `null`.

### Verdict classification

`verdictFor(ratio, configOrThreshold?)` in `shared/scoring/verdictFor.ts` classifies a numeric smile ratio against `SCORING_CONFIG.smileThreshold` (also exported as `SMILE_THRESHOLD` in `shared/scoring/config.ts`). Both the kiosk and `services/presign` import `verdictFor` so they share a single threshold.

`SCORING_CONFIG.smileThreshold` is `0.72`, an uncalibrated placeholder pending real-photo calibration.

Classification rules:

- `ratio >= threshold` returns `"nice"`.
- `ratio < threshold` (with `ratio >= 0`) returns `"naughty"`.
- Missing (`null` or `undefined`), non-numeric, negative, or non-finite (`NaN`, `Infinity`, `-Infinity`) inputs return `null` so invalid data never produces a `"naughty"` verdict.
- Optional threshold or `ScoringConfig` overrides must provide a finite number greater than `0`, or `verdictFor` throws `RangeError`.
