# Shared Contracts

This document specifies the shared contracts between frontend, backend services, and infrastructure for `arcus-photobooth-system`.

---

## 1. S3 Keys & Layout

Bucket prefix conventions:

| Prefix | Pattern | Purpose | Written by | Read by |
|---|---|---|---|---|
| Raw Shots | `raw/{sessionId}/{index}.jpg` | One raw photo per shot (`index` = 1..3) | Kiosk (via presigned URL) | `process-photo` Lambda |
| Work Cutouts | `work/{sessionId}/{index}.png` | Background-removed cutout per shot (intermediate) | `process-photo` Lambda | `process-photo` Lambda (finalize) |
| Final Strip | `final/{sessionId}.jpg` | Finished 3-slot composite strip | `process-photo` Lambda | CloudFront / Kiosk / Admin |
| Frames | `assets/frames/{eventId}/{frameId}.png` | Baked frame overlay PNG (transparent slot openings) | Bake script / seed | `process-photo` Lambda |
| Backgrounds | `assets/backgrounds/{eventId}/{bgId}.jpg` | Background image backdrop (random per slot) | Admin / Seed script | `process-photo` Lambda |

> **Safety rule**: The Lambda event notification filter MUST match prefix `raw/` and suffix `.jpg` to prevent infinite loops when writing to `final/` or `work/`.

### Multi-shot sessions
Each guest session captures **3 shots** (`SHOT_COUNT = 3`). Every raw upload triggers the
processing Lambda, which removes the background for that shot, stores the cutout in
`work/`, and atomically increments the session's `shotsReceived` counter. The invocation
that reaches `shotsReceived == 3` finalizes: it loads all 3 cutouts, picks a random
background per slot, composites them into the frame overlay, and writes `final/{sessionId}.jpg`.

---

## 2. DynamoDB Table: State & Session Tracking

**Table Name**: Configurable via `TABLE_NAME` env var (e.g., `arcus-photobooth-sessions-dev`).

### Item Schema

| Attribute | Type | Key Type | Description |
|---|---|---|---|
| `photoId` | String (`S`) | Partition Key | Unique identifier for the session (UUID v4); also the `sessionId` |
| `connectionId` | String (`S`) | Attribute | API Gateway WebSocket connection ID |
| `status` | String (`S`) | Attribute | Session status: `connected` \| `processing` \| `done` \| `error` |
| `shotsReceived` | Number (`N`) | Attribute | Atomic counter of raw shots received (finalize at 3) |
| `eventId` | String (`S`) | Attribute | Event identifier (defaults to `default` if unspecified) |
| `bgId` | String (`S`) | Attribute | Selected background ID |
| `frameId` | String (`S`) | Attribute | Selected frame ID |
| `error` | String (`S`) | Attribute | Optional error message if status is `error` |
| `createdAt` | Number (`N`) | Attribute | Unix timestamp in milliseconds |
| `updatedAt` | Number (`N`) | Attribute | Unix timestamp in milliseconds |
| `ttl` | Number (`N`) | Attribute | Expiry timestamp in seconds (TTL: 1 hour after creation) |

---

## 3. WebSocket Realtime Protocol

### Connection URL
```
wss://{api-id}.execute-api.{region}.amazonaws.com/{stage}?photoId={sessionId}
```
`photoId` carries the session UUID; all 3 shots of a session share it.

### Outbound Messages (Server → Kiosk)

#### Processing Completed
```json
{
  "status": "done",
  "key": "final/{photoId}.jpg"
}
```

#### Processing Failed
```json
{
  "status": "error",
  "message": "Human readable error description"
}
```

### Final Image Delivery
The kiosk constructs the public URL for the finished strip:
```
https://{CLOUDFRONT_DOMAIN}/final/{sessionId}.jpg
```

---

## 4. Environment Variables

| Variable | Description | Example | Used in |
|---|---|---|---|
| `BUCKET_NAME` | S3 photobooth bucket name | `arcus-photobooth-storage-dev` | `process-photo`, `presign` |
| `TABLE_NAME` | DynamoDB sessions table name | `arcus-photobooth-sessions-dev` | `process-photo`, `ws-*` |
| `WS_ENDPOINT` | API Gateway WebSocket management endpoint | `https://{id}.execute-api.ap-southeast-1.amazonaws.com/dev` | `process-photo` |
| `BEDROCK_REGION` | AWS region where Bedrock model runs | `us-east-1` | `process-photo` |
| `BEDROCK_MODEL_ID` | Bedrock model / inference profile ID | `us.stability.stable-image-remove-background-v1:0` | `process-photo` |
| `DEFAULT_EVENT_ID` | Default event ID when unspecified | `default` | `process-photo` |
| `CLOUDFRONT_DOMAIN` | CloudFront distribution domain | `d123456789.cloudfront.net` | Kiosk frontend |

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
