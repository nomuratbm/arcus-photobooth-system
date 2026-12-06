# Backend integration and handoff specification (v2)

## 1. Scope and owned deliverables

This document specifies the v2 backend deliverables owned by Justine in `arcus-photobooth-system` (X-Mas Edition) and the handoffs to Ryan (infrastructure), Ethan (kiosk), Lawrence (`services/process-photo` and `shared/scoring`), and Tom (`/print` and assets). Justine owns the shared DynamoDB and WebSocket state library (`shared/lib`), WebSocket lifecycle handlers (`services/ws-connect`, `services/ws-disconnect`), upload presigning and analysis validation (`services/presign`), the development S3 processor stub (`services/process-photo-stub`), and the end-to-end integration test runner.

### Files implemented

Shared backend library (`shared/lib`):

- `shared/lib/index.ts`: Barrel exports for shared types, photo ID helpers, DynamoDB status transitions, and WebSocket notifications.
- `shared/lib/types.ts`: Canonical v2 TypeScript types and runtime guards (`PhotoStatus`, `Verdict`, `ErrorCode`, `Face`, `FaceAnalysis`, `PhotoSessionItem`, `KioskMessage`, and helper option and result types).
- `shared/lib/photo-id.ts`: Lowercase UUID v4 validator (`validatePhotoId`), raw key parser (`parseRawPhotoKey`), and S3 key builders (`buildRawPhotoKey`, `buildFinalPhotoKey`).
- `shared/lib/set-status.ts`: Atomic DynamoDB state transitions (`setStatus`), strongly consistent session lookup (`getSessionItem` with `ConsistentRead: true`), and shared DynamoDB client and error helpers.
- `shared/lib/notify-kiosk.ts`: Live `connectionId` lookup and API Gateway WebSocket notification sender (`notifyKiosk`) with `GoneException` (HTTP 410) no-op handling and endpoint normalization (`normalizeWsEndpoint`).
- `shared/lib/package.json`, `shared/lib/package-lock.json`, `shared/lib/tsconfig.json`, `shared/lib/tsconfig.build.json`: Package manifest, lockfile, and TypeScript configs for `@arcus/lib`.
- `shared/lib/tests/photo-id.test.ts`, `shared/lib/tests/set-status.test.ts`, `shared/lib/tests/notify-kiosk.test.ts`: Offline unit tests for `shared/lib`.

WebSocket lifecycle services (`services/ws-connect` and `services/ws-disconnect`):

- `services/ws-connect/index.mjs`: API Gateway WebSocket `$connect` Lambda handler. Validates `photoId` from scalar and multi-value query strings, registers `connectionId`, sets a 1-hour TTL, preserves existing `status` on reconnect, and rejects expired sessions.
- `services/ws-connect/validate-photo-id.mjs`: Lowercase UUID v4 validator enforcing version 4 and RFC 4122 variant bits.
- `services/ws-connect/package.json`, `services/ws-connect/package-lock.json`, `services/ws-connect/test/handler.test.mjs`: Service manifest, lockfile, and offline unit tests.
- `services/ws-disconnect/index.mjs`: API Gateway WebSocket `$disconnect` Lambda handler. Queries the reverse GSI by `connectionId`, conditionally removes `connectionId`, and keeps the session record and status intact.
- `services/ws-disconnect/validate-photo-id.mjs`: Self-contained UUID v4 validator for the disconnect service boundary.
- `services/ws-disconnect/package.json`, `services/ws-disconnect/package-lock.json`, `services/ws-disconnect/test/handler.test.mjs`: Service manifest, lockfile, and offline unit tests.

Presign service and E2E test runner (`services/presign`):

- `services/presign/src/index.ts`: HTTP `POST /presign` and `OPTIONS /presign` Lambda handler. Validates HTTP method, JSON media type, strict base64 encoding, `32768`-byte body limit, `photoId`, `expiresIn`, and `analysis`, writes `analysis`, `verdict`, and `updatedAt` conditionally to DynamoDB for an active `connected` session, and signs an S3 `PUT` URL for `raw/{photoId}.jpg` with `requestChecksumCalculation: "WHEN_REQUIRED"` and `signableHeaders: new Set(["content-type", "host"])`.
- `services/presign/src/validate-analysis.ts`: Validates `FaceAnalysis` dimensions, face array bounds, bounded box overhang, all five landmarks, eye distance, and `smileRatio`. Imports `verdictFor` directly from `shared/scoring` to derive `verdict`.
- `services/presign/src/delivery-url.ts`: CloudFront delivery URL builder (`buildDeliveryUrl`) enforcing domain format and `final/{photoId}.jpg`.
- `services/presign/package.json`, `services/presign/package-lock.json`, `services/presign/tsconfig.json`: Service manifest, `esbuild` build script (`dist/index.mjs`), lockfile, and TypeScript config.
- `services/presign/test/handler.test.ts`, `services/presign/test/validate-analysis.test.ts`, `services/presign/test/delivery-url.test.ts`, `services/presign/test/assets.test.ts`, `services/presign/test/e2e-runner.test.ts`: Offline Vitest suites.
- `services/presign/test/e2e-runner.mjs`, `services/presign/test/e2e-runner.d.mts`, `services/presign/test/generate-assets.mjs`, `services/presign/test/shims.d.ts`: Live E2E test runner, type declarations, and sample PNG fixture generator.

Development processor stub (`services/process-photo-stub`):

- `services/process-photo-stub/src/index.ts`: S3-triggered development stub Lambda. Validates `BUCKET_NAME`, `TABLE_NAME`, `WS_ENDPOINT`, and optional `STUB_DELAY_MS`, filters records to `BUCKET_NAME` and `raw/{photoId}.jpg`, claims `processing`, loads stored `analysis` and `verdict`, waits `STUB_DELAY_MS` milliseconds, copies `raw/{photoId}.jpg` to `final/{photoId}.jpg` with `MetadataDirective: "REPLACE"`, `ContentType: "image/jpeg"`, `CacheControl: "public, max-age=86400"`, and `Metadata: { verdict }`, marks `done`, and calls `notifyKiosk`.
- `services/process-photo-stub/package.json`, `services/process-photo-stub/package-lock.json`, `services/process-photo-stub/tsconfig.json`, `services/process-photo-stub/tests/handler.test.ts`: Service manifest, `esbuild` build script (`dist/index.mjs`), lockfile, TypeScript config, and offline Vitest suite.

Sample fixtures and contracts:

- `assets/frames/sample-event-001/frame.png`, `assets/backgrounds/sample-event-001/background.png`: Sample 1200x1600 PNG fixtures verified by `services/presign/test/assets.test.ts`.
- `shared/contracts.md`, `docs/backend-integration.md`: Shared v2 contracts and this integration specification.

---

## 2. Installation, testing, and packaging

### Installation

Use Node.js 20 or later (LTS). Because the repository has no root workspace hoisting and services import TypeScript modules from `shared/lib` and `shared/scoring`, install dependencies in `shared/lib` and `shared/scoring` first:

```bash
(cd shared/lib && npm ci)
(cd shared/scoring && npm ci)
(cd services/ws-connect && npm ci)
(cd services/ws-disconnect && npm ci)
(cd services/presign && npm ci)
(cd services/process-photo-stub && npm ci)
```

### Offline typechecking and automated testing

Run these commands from the repository root with no AWS credentials or network access:

```bash
(cd shared/lib && npm run typecheck && npm test)
(cd shared/scoring && npm run typecheck && npm test)
(cd services/ws-connect && npm test)
(cd services/ws-disconnect && npm test)
(cd services/presign && npm run typecheck && npm test)
(cd services/process-photo-stub && npm run typecheck && npm test)
```

### Packaging for deployment

Create `dist/` at the repository root before packaging (`mkdir -p dist`). Run offline tests before stripping dev dependencies in `ws-connect` and `ws-disconnect`.

`services/ws-connect` and `services/ws-disconnect` are plain `.mjs` packages and ship with their production `node_modules/`:

```bash
# ws-connect
(cd services/ws-connect && npm ci --omit=dev && zip -r ../../dist/ws-connect.zip index.mjs validate-photo-id.mjs package.json node_modules/)

# ws-disconnect
(cd services/ws-disconnect && npm ci --omit=dev && zip -r ../../dist/ws-disconnect.zip index.mjs validate-photo-id.mjs package.json node_modules/)
```

`services/presign` and `services/process-photo-stub` compile with `esbuild` into self-contained `dist/index.mjs` bundles via `npm run build` (`--bundle --platform=node --target=node20 --format=esm --external:@aws-sdk/*`). The bundle inlines `shared/lib` and `shared/scoring` so no parent-directory imports remain, and leaves `@aws-sdk/*` external because the AWS Lambda Node.js 20 runtime provides `@aws-sdk/*`. Include `package.json` so Node.js 20 recognizes `"type": "module"`:

```bash
# presign
(cd services/presign && npm run build && zip -r ../../dist/presign.zip dist/index.mjs package.json)

# process-photo-stub
(cd services/process-photo-stub && npm run build && zip -r ../../dist/process-photo-stub.zip dist/index.mjs package.json)
```

### Opt-in live end-to-end testing

`services/presign/test/e2e-runner.mjs` tests a deployed stack end to end. It runs the happy path first and then runs three negative cases unless `SKIP_NEGATIVE_E2E=1` is set:

1. Happy path: opens a WebSocket connection with `photoId`, sends `POST /presign` with `{ photoId, analysis }` (fixture coordinates scaled to the decoded test JPEG dimensions), validates `uploadUrl`, `key`, and `verdict`, uploads the JPEG via `PUT` with the returned headers, waits for `{ status: "done", key, verdict }` over WebSocket, confirms the verdicts match, downloads `final/{photoId}.jpg` from CloudFront, and decodes the JPEG with `jpeg-js`.
2. Negative case `no_face`: connects a session and sends `analysis.faces: []`, expecting HTTP `400` and `code: "NO_FACE"`.
3. Negative case `malformed_analysis`: connects a session and sends an out-of-bounds landmark with an out-of-range `smileRatio`, expecting HTTP `400` and `code: "INVALID_ANALYSIS"`.
4. Negative case `unconnected_session`: sends a valid `analysis` for a `photoId` with no active WebSocket session, expecting HTTP `400` and `code: "INVALID_ANALYSIS"`.
5. Optional negative case `expired_session`: when `EXPIRED_PHOTO_ID` is set, sends a valid `analysis` for that expired session ID and expects HTTP `400` and `code: "INVALID_ANALYSIS"`.

Run the live suite from `services/presign`:

```bash
cd services/presign
export WS_URL="wss://<api-id>.execute-api.<region>.amazonaws.com/<stage>"
export PRESIGN_URL="https://<api-id>.execute-api.<region>.amazonaws.com/<stage>/presign"
export CLOUDFRONT_DOMAIN="<distribution-id>.cloudfront.net"
export TEST_IMAGE_PATH="/path/to/test-subject.jpg"
export TEST_TIMEOUT_MS=60000
# Optional: set EXPIRED_PHOTO_ID="<expired-uuid-v4>" to run the expired_session negative check
# Optional: set SKIP_NEGATIVE_E2E=1 to run only the happy path
# export SKIP_NEGATIVE_E2E=1

npm run test:e2e
```

---

## 3. Handler specifications and event formats

| Service | File entry point | Lambda handler setting | Trigger and event format |
|---|---|---|---|
| `ws-connect` | `services/ws-connect/index.mjs` | `index.handler` | API Gateway WebSocket `$connect` route (v1 proxy event) |
| `ws-disconnect` | `services/ws-disconnect/index.mjs` | `index.handler` | API Gateway WebSocket `$disconnect` route (v1 proxy event) |
| `presign` | `services/presign/dist/index.mjs` | `dist/index.handler` | API Gateway HTTP API (v2 payload) or REST API (v1 payload) `POST` and `OPTIONS` |
| `process-photo-stub` | `services/process-photo-stub/dist/index.mjs` | `dist/index.handler` | S3 `ObjectCreated` event filtered to prefix `raw/` and suffix `.jpg` |

### Event formats handled

Each Lambda validates its trigger payload at the entry boundary:

- `ws-connect` reads `event.requestContext.connectionId`, `event.queryStringParameters.photoId`, and `event.multiValueQueryStringParameters.photoId`. Duplicate, conflicting, or malformed multi-value query parameters return HTTP `400` without writing to DynamoDB.
- `ws-disconnect` reads `event.requestContext.connectionId`. The disconnect event does not contain `photoId`.
- `presign` supports REST API v1 (`event.httpMethod`, `event.headers`, `event.body`) and HTTP API v2 (`event.requestContext.http.method`, `event.headers`, `event.body`, `event.isBase64Encoded`). It accepts `application/json` with optional parameters such as `charset=utf-8` and rejects non-JSON media types such as `application/jsonp` with HTTP `415`. It enforces strict base64 decoding (returning HTTP `400` on invalid characters or padding) and rejects decoded UTF-8 bodies larger than `32768` bytes with HTTP `413`.
- `process-photo-stub` iterates over `event.Records` and skips any record whose bucket does not match `BUCKET_NAME` or whose key does not match `^raw/{lowercase-uuid-v4}\.jpg$`. For matching records, it claims `processing` with `setStatus`, loads the session with `getSessionItem` (`ConsistentRead: true`), checks stored `analysis` and `verdict`, sleeps `STUB_DELAY_MS` milliseconds, copies `raw/{photoId}.jpg` to `final/{photoId}.jpg` via `CopyObject` with `MetadataDirective: "REPLACE"`, `ContentType: "image/jpeg"`, `CacheControl: "public, max-age=86400"`, and `Metadata: { verdict }`, sets status to `done`, and notifies the kiosk with `notifyKiosk`. Missing stored `analysis` or `verdict` transitions the session to `error` with `code: "INVALID_ANALYSIS"`. Unexpected runtime failures transition the session to `error` with `code: "INTERNAL"`, attempt error notification, and rethrow for Lambda metrics and logs.

---

## 4. Environment variables matrix

| Environment variable | Service | Required | Default and description |
|---|---|---|---|
| `TABLE_NAME` | `ws-connect`, `ws-disconnect`, `presign`, `process-photo-stub` | Yes | DynamoDB table name storing photo session state. |
| `CONNECTION_INDEX_NAME` | `ws-disconnect` | Yes | GSI name on `connectionId` (recommended: `connectionId-index`). |
| `BUCKET_NAME` | `presign`, `process-photo-stub` | Yes | S3 bucket name for raw uploads and final copies. `process-photo-stub` validates each S3 event record bucket against this value. |
| `ALLOWED_ORIGIN` | `presign` | No | Exact allowed browser origin for CORS headers (for example, `https://kiosk.arcus.org`). |
| `WS_ENDPOINT` | `process-photo-stub` | Yes | API Gateway WebSocket management URL (`https://...` or `wss://...`). |
| `STUB_DELAY_MS` | `process-photo-stub` | No | Artificial processing delay in milliseconds as a non-negative integer (default `2000`). |
| `WS_URL` | `e2e-runner` | Yes (live) | Target WebSocket API URL (`wss://...`). |
| `PRESIGN_URL` | `e2e-runner` | Yes (live) | Target HTTP URL for the presign Lambda (`https://.../presign`). |
| `CLOUDFRONT_DOMAIN` | `e2e-runner` | Yes (live) | Target CloudFront domain for final image delivery. |
| `TEST_IMAGE_PATH` | `e2e-runner` | Yes (live) | Local path to a valid JPEG test image. |
| `TEST_TIMEOUT_MS` | `e2e-runner` | No (live) | Overall test timeout in milliseconds as a positive integer (default `60000`). |
| `SKIP_NEGATIVE_E2E` | `e2e-runner` | No (live) | Set to `1` to skip the negative E2E cases and run only the happy path. |
| `EXPIRED_PHOTO_ID` | `e2e-runner` | No (live) | Expired session `photoId` used to run the optional `expired_session` negative check. |

---

## 5. Protocols and contracts

### Photo ID format

All backend services require a lowercase UUID v4 matching:

```text
^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$
```

Validation requirements:

- The 13th character must be `4` (version 4).
- The 17th character must be `8`, `9`, `a`, or `b` (RFC 4122 variant 1).
- Non-v4 UUIDs, all-zero UUIDs, uppercase characters, path traversals (`..`), slashes, backslashes, and malformed strings are rejected with HTTP `400`.
- Ethan's kiosk UI generates `photoId` with `crypto.randomUUID()` and reuses that value across WebSocket connect, presign, upload, and result display.

### WebSocket connect handshake

- Request URL: `wss://<endpoint>?photoId=<photoId>`
- Success response: HTTP `200` (connection accepted)
- Error responses: HTTP `400` (missing, invalid, or ambiguous `photoId`), HTTP `409` (session expired), HTTP `500` (missing configuration or database failure)
- The `$connect` handler completes synchronously before the socket opens and sends no initial WebSocket message.

### HTTP `POST /presign` request and response

Send a `POST` request to `/presign` with `Content-Type: application/json` (parameters such as `charset=utf-8` are accepted) and a UTF-8 body of at most `32768` bytes containing `photoId`, `analysis`, and optional `expiresIn` (integer `60` to `300`, default `180`):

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
  },
  "expiresIn": 180
}
```

`services/presign` validates `analysis` against the rules in `shared/contracts.md` Section 3 (image dimensions `[1, 16384]`, `1` to `20` faces, bounded box overhang and image intersection, all five landmarks inside `[0, width]` by `[0, height]`, non-zero eye distance, `smileRatio` in `[0, 5]`), derives `verdict` with `verdictFor` from `shared/scoring`, and stores `analysis`, `verdict`, and `updatedAt` in DynamoDB before signing the upload URL.

Success response (HTTP `200`) with headers `Content-Type: application/json` and `Cache-Control: no-store`:

```json
{
  "uploadUrl": "https://<bucket>.s3.<region>.amazonaws.com/raw/a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d.jpg?X-Amz-...",
  "key": "raw/a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d.jpg",
  "verdict": "nice",
  "expiresIn": 180,
  "headers": {
    "Content-Type": "image/jpeg"
  }
}
```

Presigning configuration:

- `S3Client` runs with `requestChecksumCalculation: "WHEN_REQUIRED"` so the SDK does not bind the signed `PUT` URL to an empty-body checksum (`x-amz-checksum-crc32=AAAAAA==`).
- `getSignedUrl` runs with `signableHeaders: new Set(["content-type", "host"])` so `Content-Type: image/jpeg` is required in `X-Amz-SignedHeaders`.
- Presign does not inspect uploaded photo bytes. Downstream processing validates and decodes the JPEG.

Error responses use `{ code, message }` across all non-2xx JSON responses:

```json
{
  "code": "NO_FACE",
  "message": "Analysis must contain at least one face"
}
```

HTTP status mapping:

- `400`: Malformed JSON, unknown fields, invalid base64, invalid `photoId`, invalid `expiresIn`, zero faces (`NO_FACE`), invalid `analysis` (`INVALID_ANALYSIS`), or a missing, expired, or non-`connected` DynamoDB session (`INVALID_ANALYSIS`).
- `405`: Method other than `POST` or `OPTIONS` (includes `Allow: POST, OPTIONS` and `code: "INVALID_ANALYSIS"`).
- `413`: Decoded UTF-8 body larger than `32768` bytes (`code: "INVALID_ANALYSIS"`).
- `415`: Missing or non-JSON `Content-Type` (`code: "INVALID_ANALYSIS"`).
- `500`: Missing `BUCKET_NAME` or `TABLE_NAME`, DynamoDB update failure, or S3 signing failure (`code: "INTERNAL"`).

### S3 direct upload

- Method: `PUT`
- URL: `uploadUrl` from the presign response
- Headers: Include every header returned in `headers` (`Content-Type: image/jpeg`)
- Body: Raw JPEG binary bytes

### Stub processing output (`process-photo-stub`)

`process-photo-stub` copies `raw/{photoId}.jpg` to `final/{photoId}.jpg` with `CopyObjectCommand` using:

- `MetadataDirective: "REPLACE"`
- `ContentType: "image/jpeg"`
- `CacheControl: "public, max-age=86400"`
- `Metadata: { verdict }` (stored as `x-amz-meta-verdict`)

### WebSocket processing notifications

Both `process-photo-stub` and the v2 `process-photo` handler notify the kiosk through `notifyKiosk` in `shared/lib`.

Success notification:

```json
{
  "status": "done",
  "key": "final/a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d.jpg",
  "verdict": "nice"
}
```

Error notification:

```json
{
  "status": "error",
  "code": "INVALID_ANALYSIS",
  "message": "Missing stored analysis or verdict for photo"
}
```

Canonical error codes are `NO_FACE`, `INVALID_ANALYSIS`, `ASSET_MISSING`, and `INTERNAL`.

### Final image delivery

Final images are served through CloudFront with S3 Origin Access Control (OAC) at `https://${CLOUDFRONT_DOMAIN}/final/${photoId}.jpg`. `buildDeliveryUrl(domain, key)` in `services/presign/src/delivery-url.ts` validates the domain and `final/{photoId}.jpg` key format.

---

## 6. State management and concurrency policies

### DynamoDB table schema

- Table name: Provided via `TABLE_NAME`.
- Partition key: `photoId` (String).
- TTL attribute: `ttl` (Number, Unix epoch seconds).
- Attributes: `connectionId` (String), `status` (`connected`, `processing`, `done`, or `error`), `analysis` (Map), `verdict` (`nice` or `naughty`), `errorCode` (String), `error` (String), `updatedAt` (Number, Unix epoch milliseconds), and `ttl` (Number, `now + 3600`).

### Reverse lookup GSI (prerequisite for Ryan)

Because `$disconnect` receives only `connectionId`, provision a Global Secondary Index:

- Index name: Provided via `CONNECTION_INDEX_NAME` (recommended: `connectionId-index`).
- Partition key: `connectionId` (String).
- Projected attributes: `KEYS_ONLY` (`photoId` is automatically projected from the base table).

### Connect concurrency and status preservation (`services/ws-connect`)

`ws-connect` executes an atomic `UpdateCommand`:

```text
SET connectionId = :cid, #ttl = :ttl, #st = if_not_exists(#st, :initial_status)
ConditionExpression: attribute_not_exists(photoId) OR #ttl >= :now_epoch
```

- New sessions start at `status = "connected"` with `ttl = now + 3600`.
- Reconnecting to an unexpired session updates `connectionId` and `ttl` while preserving existing `status`, `analysis`, and `verdict`.
- Expired sessions fail the condition and return HTTP `409`.

### Disconnect safety and stale socket protection (`services/ws-disconnect`)

`ws-disconnect` queries the reverse GSI by `connectionId` with an initial attempt and up to 3 retries (`150`, `300`, and `450` ms) to absorb GSI eventual consistency lag. For each matching item, it runs a conditional update:

```text
REMOVE connectionId
ConditionExpression: attribute_exists(photoId) AND connectionId = :cid
```

If an older socket disconnects after the kiosk reconnects on a newer socket, the condition fails safely without disturbing the active connection or session status.

### Presign session write (`services/presign`)

`presign` writes validated `analysis`, `verdict`, and `updatedAt` atomically with `UpdateCommand`:

```text
SET #analysis = :analysis, #verdict = :verdict, #updatedAt = :updatedAt
ConditionExpression: attribute_exists(photoId) AND #ttl >= :nowSec AND #status = :connected
```

Retries while the session remains `connected` and unexpired overwrite `analysis` and `verdict` cleanly. Requests for missing, expired, `processing`, `done`, or `error` sessions fail the condition and return HTTP `400` with `code: "INVALID_ANALYSIS"`.

### Processor state transitions and notifications (`shared/lib`)

- `setStatus` enforces `#ttl >= :nowSec` and valid prior states: `processing` from `connected` or `processing`, `done` from `processing`, and `error` from `connected` or `processing`. Terminal `done` and `error` states are never overwritten.
- `getSessionItem` uses `ConsistentRead: true` so processors read the `analysis`, `verdict`, and `connectionId` written right before upload.
- `notifyKiosk` fetches the latest `connectionId` at send time and treats a missing `connectionId` or `GoneException` (HTTP 410) as a clean no-op.

---

## 7. Least-privilege IAM policies

Attach `AWSLambdaBasicExecutionRole` (or equivalent CloudWatch Logs permissions) to every Lambda execution role in addition to the service-specific policy below.

### 1. `ws-connect` Lambda execution role

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DynamoDBConnectUpdate",
      "Effect": "Allow",
      "Action": [
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:*:*:table/${TABLE_NAME}"
    }
  ]
}
```

### 2. `ws-disconnect` Lambda execution role

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DynamoDBGSIQuery",
      "Effect": "Allow",
      "Action": [
        "dynamodb:Query"
      ],
      "Resource": "arn:aws:dynamodb:*:*:table/${TABLE_NAME}/index/${CONNECTION_INDEX_NAME}"
    },
    {
      "Sid": "DynamoDBDisconnectUpdate",
      "Effect": "Allow",
      "Action": [
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:*:*:table/${TABLE_NAME}"
    }
  ]
}
```

### 3. `presign` Lambda execution role

`presign` writes `analysis`, `verdict`, and `updatedAt` to DynamoDB before signing the S3 upload URL, so its role requires both `s3:PutObject` and `dynamodb:UpdateItem`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "S3PresignPutObject",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::${BUCKET_NAME}/raw/*"
    },
    {
      "Sid": "DynamoDBPresignUpdate",
      "Effect": "Allow",
      "Action": [
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:*:*:table/${TABLE_NAME}"
    }
  ]
}
```

### 4. `process-photo-stub` Lambda execution role

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "S3ReadRawObjects",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject"
      ],
      "Resource": "arn:aws:s3:::${BUCKET_NAME}/raw/*"
    },
    {
      "Sid": "S3WriteFinalObjects",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::${BUCKET_NAME}/final/*"
    },
    {
      "Sid": "DynamoDBSessionState",
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:*:*:table/${TABLE_NAME}"
    },
    {
      "Sid": "WebSocketPostToConnection",
      "Effect": "Allow",
      "Action": [
        "execute-api:ManageConnections"
      ],
      "Resource": "arn:aws:execute-api:*:*:${WS_API_ID}/${WS_STAGE}/POST/@connections/*"
    }
  ]
}
```

---

## 8. Team handoffs and prerequisites

### Infrastructure owner (Ryan)

1. Provision the DynamoDB sessions table with partition key `photoId` (String), native TTL on `ttl`, and the reverse-lookup GSI on `connectionId` (`KEYS_ONLY`, recommended name `connectionId-index`).
2. Configure S3 bucket CORS for direct browser `PUT` uploads from the kiosk origin (`AllowedMethods: ["PUT"]`, `AllowedHeaders: ["Content-Type"]`, `AllowedOrigins: ["<kiosk-origin>"]`).
3. Configure the S3 `ObjectCreated` notification trigger with prefix `raw/` and suffix `.jpg`. Point it to `process-photo-stub` for dev integration, then switch it to `process-photo` once the v2 handler is wired.
4. Integrate WebSocket `$connect` and `$disconnect` routes plus HTTP `POST /presign` and `OPTIONS /presign` routes. Set `ALLOWED_ORIGIN` on `presign` to the exact kiosk origin and keep API Gateway CORS aligned with it.
5. Attach the four least-privilege IAM policies in Section 7 (including `dynamodb:UpdateItem` on `presign`) along with CloudWatch logging and API Gateway invoke permissions.
6. Configure CloudFront with S3 Origin Access Control (OAC) for `final/*` only so `raw/*` and `assets/*` stay private.
7. Upload the event hat and verdict frames to `assets/hats/santa.png`, `assets/frames/{eventId}/nice.png`, and `assets/frames/{eventId}/naughty.png`.

### Kiosk owner (Ethan)

1. Generate a lowercase UUID v4 `photoId` with `crypto.randomUUID()` and reuse it for the entire guest session.
2. Open `wss://<endpoint>?photoId=<photoId>` and wait for `onopen` before calling `/presign`.
3. Run face detection and smile scoring on the mirrored captured still, then send `POST /presign` with `{ photoId, analysis }`. Handle HTTP `400` responses with `code: "NO_FACE"` or `code: "INVALID_ANALYSIS"`.
4. Upload the raw JPEG bytes to `uploadUrl` using HTTP `PUT` with every header returned in `headers` (`Content-Type: image/jpeg`).
5. Listen for `{ status: "done", key: "final/<photoId>.jpg", verdict }` or `{ status: "error", code, message }` over WebSocket, and load `https://${CLOUDFRONT_DOMAIN}/${key}`.

### Processing and scoring owner (Lawrence)

1. Wire `services/process-photo/src/index.ts` (currently running the legacy v1 three-shot handler) to the v2 pipeline helpers (`services/process-photo/src/normalize.ts`, `services/process-photo/src/pipeline.ts`, and `saveFinalJpegToS3` in `services/process-photo/src/s3.ts`) and `shared/lib` (`parseRawPhotoKey`, `setStatus`, `getSessionItem`, and `notifyKiosk`).
2. Keep S3 final object writes aligned with `shared/contracts.md` Section 1 (`ContentType: "image/jpeg"`, `CacheControl: "public, max-age=86400"`, `Metadata: { verdict }`).
3. Calibrate `SCORING_CONFIG.smileThreshold` (`0.72`) and `DEFAULT_TURNED_FACE_THRESHOLD` (`0.75`) in `shared/scoring` on real kiosk photos.

### Print desk and assets owner (Tom)

1. Load finished photos from `final/{photoId}.jpg` and read the verdict from S3 object metadata `x-amz-meta-verdict` (`nice` or `naughty`, read case-insensitively) in `/print`.
2. Supply production 1200x1600 transparent PNG frames at `assets/frames/{eventId}/nice.png` and `assets/frames/{eventId}/naughty.png`, plus the 818x671 transparent hat asset at `assets/hats/santa.png`.

---

## 9. Security and operational notes

- Session scoping: `photoId` links an upload to a WebSocket session and does not provide multi-tenant authentication. Add session tokens if the backend is exposed beyond a dedicated event kiosk.
- Direct upload inspection: S3 presigned `PUT` enforces the signed `Content-Type: image/jpeg` header but does not inspect bytes. `services/process-photo/src/normalize.ts` decodes and verifies the image stream with Sharp before compositing.
- Eventual TTL cleanup: DynamoDB TTL deletion runs asynchronously. `ws-connect`, `presign`, and `shared/lib` (`setStatus`) all enforce `#ttl >= :now` in every conditional write so expired sessions cannot accept uploads or state changes.
- Infinite-loop safety: S3 event filters must match prefix `raw/` and suffix `.jpg`. `process-photo-stub` also validates the record bucket against `BUCKET_NAME` and parses keys with `parseRawPhotoKey`, rejecting `final/`, `assets/`, and non-UUID keys.

---

## 10. Verification commands and integration readiness

### Local verification commands

Run these commands from the repository root after running the installation commands in Section 2:

| Package or service | Typecheck | Unit tests | Bundle build |
|---|---|---|---|
| `shared/lib` | `cd shared/lib && npm run typecheck` | `cd shared/lib && npm test` | `cd shared/lib && npm run build` |
| `shared/scoring` | `cd shared/scoring && npm run typecheck` | `cd shared/scoring && npm test` | `cd shared/scoring && npm run build` |
| `services/ws-connect` | Not applicable (plain `.mjs`) | `cd services/ws-connect && npm test` | Not applicable (plain `.mjs`) |
| `services/ws-disconnect` | Not applicable (plain `.mjs`) | `cd services/ws-disconnect && npm test` | Not applicable (plain `.mjs`) |
| `services/presign` | `cd services/presign && npm run typecheck` | `cd services/presign && npm test` | `cd services/presign && npm run build` |
| `services/process-photo-stub` | `cd services/process-photo-stub && npm run typecheck` | `cd services/process-photo-stub && npm test` | `cd services/process-photo-stub && npm run build` |

### Integration readiness

Offline unit tests and `esbuild` builds cover `shared/lib`, `services/ws-connect`, `services/ws-disconnect`, `services/presign`, and `services/process-photo-stub` using mocked AWS SDK clients, local HTTP and WebSocket servers, and checked-in fixtures. Live AWS integration remains pending until deployment:

- Ryan: Provision the DynamoDB table, TTL, reverse-lookup GSI, IAM roles (including `dynamodb:UpdateItem` on `presign`), API Gateway routes, S3 browser PUT CORS, S3 trigger to `process-photo-stub`, and CloudFront OAC.
- Justine and Ryan: Deploy the four zips (`ws-connect.zip`, `ws-disconnect.zip`, `presign.zip`, `process-photo-stub.zip`) and run `npm run test:e2e` in `services/presign` against the deployed endpoints to verify both the happy path and the three negative cases.
- Ethan and Ryan: Verify `/presign` CORS preflight and direct S3 `PUT` uploads from the real kiosk browser origin with the signed `Content-Type` header.
- Lawrence and Tom: Wire `services/process-photo/src/index.ts` to the v2 pipeline and `shared/lib`, swap the S3 trigger from `process-photo-stub` to `process-photo`, verify composited output and `x-amz-meta-verdict` on `/print`, and calibrate the scoring thresholds.
