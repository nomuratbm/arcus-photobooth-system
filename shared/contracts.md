# Shared contracts — three-capture v2

This document defines the shared contracts between the kiosk frontend, backend Lambdas, and infrastructure for `arcus-photobooth-system` (X-Mas Edition).

## Three-capture amendment: authoritative target

The user authorized implementation of **three captures inside one 1200×3600 final frame**, with one verdict from the equally weighted mean of the three capture ratios. The merged single-photo services do not supersede that decision.

Implementation status: the user confirmed the required team sign-off. Shared coordination, versioned notifications, WebSocket resume, immutable sequential presigning, and both three-capture renderers are integrated in repository source. The active real handler uses Sharp without Bedrock, `work/`, or an unconditional counter, and the legacy Bedrock client, strip compositor, background/cutout loaders and `work/` writer have been deleted from the source tree; only the single-photo diagnostic runner (`src/pipeline.ts`) and the legacy `ServiceConfig` remain. The stub renders a framed contact sheet without hats. Kiosk/detector integration, Linux arm64 artifact acceptance, adoption, and rollout remain incomplete. Local verification is not deployment evidence; do not send v2 requests or resume messages to unchanged deployed services.

`shared/contracts.ts` is the browser-safe, type-only DTO entry point. It reuses `Face` from `shared/hat-math/types.ts` and `FaceAnalysis`, status, verdict, and error types from `shared/lib/types.ts`. Browser code must not import the AWS-bearing `shared/lib/index.ts` barrel. The backend retains separately named `LegacyKioskMessage` types during migration; `KioskMessage` now means the versioned public DTO. The notifier preserves `schemaVersion: 2` and requires the versioned message for schema-2 sessions while retaining legacy compatibility.

### Requests and responses

```ts
type ShotIndex = 1 | 2 | 3;
type ShotKey = '1' | '2' | '3';
type PresignRequest = {
  photoId: string;
  index: ShotIndex;
  eventId: string;
  analysis: FaceAnalysis;
  expiresIn?: number;
};
type PresignResponse = {
  uploadUrl: string;
  key: string;
  expiresIn: number;
  verdict?: Verdict;
  headers: { 'Content-Type': 'image/jpeg'; 'If-None-Match': '*' };
};
type KioskMessage =
  | { schemaVersion: 2; status: 'done'; key: string; verdict: Verdict }
  | { schemaVersion: 2; status: 'error'; code: ErrorCode; message: string };
type ResumeRequest = { action: 'resume'; photoId: string };
type PresignErrorCode = ErrorCode | 'ANALYSIS_CONFLICT' | 'SESSION_UNAVAILABLE';
```

`photoId` is a lowercase UUID v4 for the entire session. Accept numeric indices 1, 2, 3 in order; DynamoDB map/set indices are strings. `eventId` is a single asset-path segment matching `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, and must match the immutable event on the session. Connect takes an optional `eventId` query parameter, otherwise uses validated `DEFAULT_EVENT_ID`; reconnect cannot change an existing event. Invalid syntax is HTTP 400/`INVALID_ANALYSIS`; a valid but mismatched event is HTTP 409/`SESSION_UNAVAILABLE` at presign.

- `POST /presign` takes JSON with only the fields above; preserve strict base64 decoding, JSON media-type checks, and the 32768-byte decoded UTF-8 body limit.
- Each accepted analysis is stored immutably before signing. Require all earlier indices to exist. Collection remains `connected`, including when shot 1's S3 event arrives before shot 2's presign request.
- Canonical analysis means validated/normalized values serialized in fixed field order: width, height, smileRatio, faces; each face uses box (x, y, width, height), confidence, leftEye, rightEye, nose, mouthLeft, mouthRight; each point uses x, y. Preserve face-array order, normalize negative zero to zero, ignore JSON property ordering, and hash that canonical JSON with SHA-256. No rounding of finite values. The hash covers the full analysis, not just its ratio.
- An identical canonical retry while collecting may obtain another URL for the same immutable key. Changed analysis returns HTTP 409 `{code:'ANALYSIS_CONFLICT',message}`. Missing/expired/closed sessions, mismatched events, or missing earlier indices return HTTP 409 `{code:'SESSION_UNAVAILABLE',message}`. Check session availability first; closed sessions never receive new upload URLs, even on an identical retry.
- On accepting analysis 3, atomically store `(r1+r2+r3)/3` and `verdictFor(mean)`. Omit `verdict` from responses 1–2; require the stored aggregate verdict in response 3. Never present a single-shot verdict as the session result.
- Expiry defaults to 180 seconds; requested values must be integers 60–300. Bound the signed lifetime by `ttl - floor(nowMs/1000)` and refuse when fewer than 60 seconds remain. Return the actual signed lifetime.
- Sign both `Content-Type: image/jpeg` and `If-None-Match: *`, retaining the existing `WHEN_REQUIRED` checksum policy. The browser sends every returned required header. S3 rejects overwrites. A 412 is success only for this client's retry of its same preserved JPEG; any other 412 is an error. Accepted captures cannot be retaken under the same key; start a new session.
- Error bodies remain `{code,message}`. Preserve 400/405/413/415 handling and safe 500/`INTERNAL` responses. All handled 500s emit a nonsecret structured `event=server_error`, with cause `configuration`, `ddb_update`, or `signing`. Never log signed URLs, photos, or landmarks.

### Analysis, coordinates, and scoring

`FaceAnalysis = {width:number;height:number;smileRatio:number;faces:Face[]}` uses the existing five-landmark Face shape. No dense-landmark or pose-angle API is introduced.

- Width/height: finite integers 1–16384; product at most 32,000,000 pixels.
- Face count: 1–20. Empty faces return 400/`NO_FACE`; malformed or entirely pose-unusable analysis returns 400/`INVALID_ANALYSIS`.
- Confidence: finite 0–1. All five landmarks: finite and within `[0,width] × [0,height]`; eyes must not coincide. Require at least one `evaluateFace(face).isUsable` using the existing shared pose checks.
- Preserve the reviewed box policy: positive dimensions at most 1.5 times the respective image dimension; origins at least -0.5 times it; far edges at most 1.5 times it; intersection with the image is required.
- Smile ratio: finite 0–5 on the wire (validation bound preserved for compatibility). In the kiosk detector, each pose-usable face is scored by the bundled OpenCV Zoo `facial_expression_recognition_mobilefacenet_2022july_int8.onnx` classifier (`P(happy)` in `[0, 1]` on a 112×112 5-point similarity-aligned RGB crop), and `aggregateRatio` returns the pose-usable mean of those per-face smile probabilities (falling back to `mouthWidth / eyeDistance` only for landmark-only callers without `smileScore`). `SCORING_CONFIG.smileThreshold` is `0.50`. Invalid/turned faces are excluded, not counted as zero; no usable face means no capture acceptance. The 5-landmark `Face` wire DTO is unchanged (`smileScore` is stripped before presign).
- Final mean is across the **three capture ratios**, not all faces pooled together. For ratios 0.1, 0.1, 1.0, the mean is 0.4 regardless of the three face counts.
- Detect the exact mirrored JPEG bytes retained for upload/retry, not an earlier preview frame or a pre-encoding canvas, using `mode: "still"` (`640px` max edge) and `includeSmile: true`. Dimensions and landmarks refer to those JPEG pixels. Native capture aspect ratio is retained; 1200×3600 describes the final canvas, not raw captures.
- Live preview landmarks stay in unmirrored video coordinates; mirror once for the overlay using the documented left/right convention. Live preview runs YuNet at 10 Hz (`320px` max edge) with FER smile scoring at 2 Hz (`500ms`) carried forward across intermediate frames; this smoothed preview value is **not** the still-capture analysis.

### Storage and session coordination

| Data | Three-capture target |
|---|---|
| Raw keys | `raw/{photoId}/{index}.jpg`, indices 1–3 only |
| Final key | `final/{photoId}.jpg` |
| Frame assets | `assets/frames/default/nice.png`, `assets/frames/default/naughty.png` |
| Hat asset | `assets/hats/santa.png` |
| New `work/` writes | None |
| Final object | Create-only JPEG, `Cache-Control: public, max-age=300`, metadata `verdict`, `photoid`, `schemaversion=2` |

Session attributes (DynamoDB document form; not a browser DTO):

```ts
type ThreeShotSessionItem = {
  schemaVersion: 2;
  photoId: string;
  connectionId?: string;
  eventId: string;
  status: 'connected' | 'processing' | 'done' | 'error';
  ttl: number; // epoch seconds
  shots: Partial<Record<ShotKey, {analysis: FaceAnalysis; analysisHash: string}>>;
  receivedShots?: Set<ShotKey>; // DynamoDB string set, omitted when empty
  smileRatio?: number; // equally weighted final mean, available after analysis 3
  verdict?: Verdict;
  finalKey?: string;
  leaseToken?: string;
  leaseExpiresAt?: number; // epoch seconds
  errorCode?: ErrorCode;
  error?: string;
  updatedAt?: number; // epoch milliseconds
};
```

The transitional `PhotoSessionItem` type still permits legacy top-level `analysis`; schema-2 writers must use `ThreeShotSessionItem` and never write that top-level field. Type declarations alone do not enforce DynamoDB fencing or serializer behavior.

| Writer | Required behavior |
|---|---|
| Connect | Initialize schema, event, empty shots, and connected status only on a new record. Reconnect preserves collected/terminal data and renews the one-hour TTL; it never revives an expired record. No sends during `$connect`. |
| Disconnect | Remove only the matching current connection; preserve the record and terminal result. Preserve `connectionId-index` with `KEYS_ONLY` projection. |
| Presign | Conditional immutable sequential analysis writes on existing unexpired connected sessions; mean and verdict committed with shot 3. |
| Receipt | Atomic string-set membership; duplicates do not increment a counter. Keep collection connected. Every event, including duplicates, rechecks all three receipts. |
| Finalization | When all three receipts/analyses exist, conditionally claim processing with a unique 45-second lease; target Lambda timeout 30 seconds. No concurrent active finalizer. |
| Terminal write | Require the current unexpired lease token and live session; stale workers cannot overwrite newer state. Done stores finalKey and verdict before notification. Invalid input stores a typed error. |
| Transient failure | Throw for Lambda retry, leaving a reclaimable lease. A retry of the original event may recover after lease expiry, including a crash after writing final output. Do not acknowledge a failed finalizer as completed. |

Both renderers use `If-None-Match: *` for final writes as well as fenced DynamoDB terminal writes. A delayed S3 request cannot overwrite an existing final. Recovery after a 412 performs HEAD and verifies photo ID, schema version, verdict, JPEG content type, cache control, and nonzero size; a mismatch or failed HEAD throws, never falls back to overwrite. HEAD requires scoped `s3:GetObject` on `final/*` for both processors. The user approved this addition to the original planned processor IAM matrix for both rendering processors. This approves the target policy design only; no grant has been applied, and AWS changes remain gated on inventory and deployment approval.

DynamoDB TTL cleanup is asynchronous; validate lifetime in every state-changing operation. Keep strongly consistent reads. Preserve merged helper result unions and dependency injection during migration. Automatic async retries are bounded (target two attempts, maximum event age 3600 seconds); after exhaustion, approved explicit replay of one session is required before TTL expiry. Never recreate expired analyses.

### Result composition, resume, and delivery

The real processor loads and normalizes all three accepted JPEGs, validates decode limits, applies hats to each, and contains them without distortion or cropping in index order on an opaque 1200×3600 canvas. Preserve real backgrounds. The three slots are not hardcoded: they are read from the frame art at asset-load time, where `src/compose/slots.ts` detects the frame's large transparent photo windows and scales them into canvas space. A frame must expose exactly three transparent windows, each taken as its bounding box because artwork may overlap a window's edges; a legacy frame with a single window is tiled into three equal slots, and any other count is a terminal `ASSET_MISSING`. The nice and naughty frames of one event must expose the same number of windows, and photos are laid out on the union of the two so a tighter opening never exposes the contain background. One consistent solid contain background. Apply the verdict frame once, last. Frames are resized to the canvas with `fit: 'fill'`, so frame art must be authored at 1200×3600 or it is distorted.

The dev-only stub uses the same coordinator, dimensions, order, frames, stored aggregate verdict, metadata, and cache lifetime, but omits hats. It refuses `ENVIRONMENT=prod`; delay is an integer 0–5000 ms, default 2000. Exactly one processor receives raw notifications. Both reject malformed URI encoding, invalid/indexless keys, unexpected buckets, and expired sessions.

After every socket open/reopen the kiosk sends `{action:'resume',photoId}`. The `$default` resume branch validates the UUID and checks that the request's connection is the session's current connection before replaying durable done/error. Nonterminal sessions produce no terminal replay. Notifications preserve `schemaVersion:2`, fetch the latest connection immediately before delivery, ignore 410 without demoting done, and surface non-410 failures. Retry/resume can replay the stored result; delivery is not exactly once.

The observed development `$default` route currently invokes **disconnect**, not resume. Do not enable client resume until the tested route transition is deployed. Preserve endpoint identities. Promote the compatible kiosk/API/processor contract together during an approved paused-upload transition; never mix legacy and schema-2 sessions or roll back only one component.

### Retention, security, and acceptance gate

- Add a seven-day S3 expiration rule for `raw/` only, after approval of its effect on old raw objects and any noncurrent versions. S3 deletion is asynchronous, not an exact seven-day SLA. No new expiration for final photos or assets; final retention remains unresolved. Session TTL is not object retention.
- CloudFront serves only `final/*` through private S3 OAC, with maximum cache lifetime 300 seconds. Raw/work/assets are private. Self-host pinned, licensed detector artifacts with the kiosk, not this distribution. Preserve authorized print listing/HEAD and the admin raw proxy.
- CORS is browser policy, **not authentication**. HTTP API CORS allows the exact approved kiosk origin, POST and Content-Type; S3 CORS separately allows PUT, Content-Type and If-None-Match. Do not embed credentials or an API secret in browser code. This is a trusted-event-kiosk exposure, not a new multi-tenant authentication design.
- Keep three back-to-back captures and the 5/10-second countdown choice. Remove the Bedrock cooldown only when the replacement flow is integrated. Licensed YuNet artifacts, real-device measurements, calibration, and visual three-panel approval remain release gates.
- Target artifacts are Node.js 24/arm64, with bundled SDK/shared dependencies and matching Linux Sharp binaries for both renderers. Source builds now target Node 24 and bundle the SDK; both renderers pin Sharp 0.35.6. `infra/scripts/build-artifacts.sh` requires locked installs and an explicit digest-pinned Lambda image for native smoke tests. Docker is unavailable in the current environment, so no Linux artifact acceptance is claimed. Existing runtimes/configuration must be preserved on import; repository work does not authorize deployment or permission removal.

Team acceptance is **confirmed by the user on behalf of the relevant owners**, in response to the explicit contract-gate question. This clears the contract prerequisite for backend, kiosk, processing/scoring, detector/calibration, and infrastructure repository work. It does not establish detector/calibration readiness, inventory completeness, artifact acceptance, or approval for AWS mutations.

### Reading the retained sections below

Sections 1–4 are an explicitly **historical merged single-photo baseline**, retained to explain compatibility and migration; their keys, overwritable analysis, messages, cache duration, and build examples are not the three-capture target. Sections 5–7 retain the shared geometry/scoring definitions. Where the baseline conflicts with this amendment, this amendment governs the new implementation.

---

## 1. Historical single-photo S3 keys and object layout

Every guest session uploads one 3:4 portrait photo identified by a lowercase UUID v4 `photoId`.

| Prefix | Pattern | Purpose | Written by | Read by |
|---|---|---|---|---|
| Raw photo | `raw/{photoId}.jpg` | Original captured still | Kiosk (direct presigned PUT) | `process-photo`, `process-photo-stub` |
| Final photo | `final/{photoId}.jpg` | Composited 1200x3600 JPEG | `process-photo`, `process-photo-stub` | CloudFront, Kiosk, Admin `/print` |
| Verdict frames | `assets/frames/default/nice.png`, `assets/frames/default/naughty.png` | 1200x3600 transparent PNG frames | Asset upload | `process-photo`, `process-photo-stub` |
| Hat asset | `assets/hats/santa.png` | Transparent Santa hat PNG (818x671) | Asset upload | `process-photo` (the stub never loads a hat) |

Frame art is not per-event. `eventId` still validates at connect and presign and still routes the DynamoDB session item, but the processors resolve frames from the `default` folder only, so every session renders with the same nice/naughty pair.

### Final object headers and metadata

Writes to `final/{photoId}.jpg` must set these headers and metadata fields:

- `ContentType`: `image/jpeg`
- `CacheControl`: `public, max-age=86400`
- `Metadata.verdict`: `nice` or `naughty` (stored as `x-amz-meta-verdict` and read case-insensitively by `/print`)

When `process-photo-stub` copies `raw/{photoId}.jpg` to `final/{photoId}.jpg`, it passes `MetadataDirective: "REPLACE"` so `ContentType`, `CacheControl`, and `Metadata.verdict` are written explicitly.

### Infinite-loop safety rule

The S3 event notification filter must match prefix `raw/` and suffix `.jpg`. Both `process-photo` and `process-photo-stub` also reject any key that does not match `^raw/{lowercase-uuid-v4}\.jpg$`.

---

## 2. Historical single-photo DynamoDB table and state machine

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

## 3. Historical single-photo presign HTTP API (`services/presign`)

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

## 4. Historical WebSocket protocol, delivery, and runtime configuration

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
| `DEFAULT_EVENT_ID` | Event ID applied at connect when the query parameter is absent (`default`). Frame assets are not derived from it. | `ws-connect`, `process-photo` (diagnostic config fallback) |
| `STUB_DELAY_MS` | Artificial delay in milliseconds for `process-photo-stub` (default `2000`) | `process-photo-stub` |
| `CLOUDFRONT_DOMAIN` | CloudFront distribution domain | Kiosk (`NEXT_PUBLIC_CLOUDFRONT_DOMAIN`), E2E test script |

### Lambda build convention

Shared modules (`shared/lib`, `shared/hat-math`, and `shared/scoring`) are authored in TypeScript. Each TypeScript Lambda service (`services/presign`, `services/process-photo-stub`, and `services/process-photo`) compiles into a self-contained `dist/index.mjs` bundle with `esbuild --bundle --platform=node --target=node20 --format=esm --external:@aws-sdk/*` so deployment zips have no parent-directory imports and require no TypeScript loader on AWS Lambda Node 20.

`services/process-photo` also passes `--external:sharp --external:dotenv` in addition to `--external:@aws-sdk/*` so native Sharp binaries stay outside the bundle and are packaged separately for Linux by `services/process-photo/scripts/package-lambda.sh`.

Because `shared/lib` imports `@aws-sdk/*` and the repository has no root workspace hoisting, run `cd shared/lib && npm ci` on a fresh checkout before running `typecheck` or `test` in services that import `shared/lib`.

---

## 5. Face object

The planned kiosk detector (`apps/kiosk/lib/vision`, not yet integrated) produces face objects for `analysis.faces`, `shared/scoring`, and `shared/hat-math`. The canonical TypeScript definition lives in `shared/hat-math/types.ts` and is re-exported by `shared/contracts.ts`.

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

- Coordinates are pixels of the image the face was detected on. For each uploaded capture, coordinates match that exact mirrored JPEG at its native aspect ratio; captures are cropped to 4:3 landscape by the kiosk, and only the final canvas is fixed (1200×3600, a 1:3 strip).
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

The hat asset at `assets/hats/santa.png` is an 818x671 transparent PNG with the fur brim centered along the bottom. Verdict frames are 1200x3600 transparent PNGs whose three photo windows are fully transparent (alpha 0) so the compositor can locate them. Decorations may overlap a window's edges; the compositor uses each window's bounding box and unions the nice and naughty pair into one shared layout.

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

### Smile score & fallback formula

When the detector supplies a finite `smileScore` in `[0, 1]` (`P(happy)` from `facial_expression_recognition_mobilefacenet_2022july_int8.onnx`), `computeSmileRatio(face)` validates face geometry and returns `face.smileScore`. When `smileScore` is omitted (legacy/landmark-only callers), it falls back to:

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

`SCORING_CONFIG.smileThreshold` is `0.50`, calibrated against `assets/test/sample-set-1` (109 detected faces across 15 guest sessions) using the bundled YuNet detector and OpenCV Zoo `facial_expression_recognition_mobilefacenet_2022july_int8.onnx` (`P(happy)` in `[0, 1]`); evidence and reproduction steps live in `docs/pr-evidence/smile-calibration/`.

At `0.50`, the classifier achieves `0.8959` ROC AUC and `84.3%` face-level accuracy (`57/61` labeled smiles score `nice`, `34/47` labeled neutral/non-smile faces score `naughty`), cleanly separating smiling sessions (`0.5202`–`1.0000`, `nice`) from non-smiling sessions (`0.3335`–`0.3605`, `naughty`). The `checkTurnedFace` threshold (`0.75`) remains an uncalibrated placeholder; it excluded 5 clearly turned sample faces.

Classification rules:

- `ratio >= threshold` returns `"nice"`.
- `ratio < threshold` (with `ratio >= 0`) returns `"naughty"`.
- Missing (`null` or `undefined`), non-numeric, negative, or non-finite (`NaN`, `Infinity`, `-Infinity`) inputs return `null` so invalid data never produces a `"naughty"` verdict.
- Optional threshold or `ScoringConfig` overrides must provide a finite number greater than `0`, or `verdictFor` throws `RangeError`.
