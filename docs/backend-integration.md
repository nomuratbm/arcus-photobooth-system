# Backend integration and handoff specification (v2)

## Three-capture amendment and migration status

The authoritative target is the three-capture amendment in [`shared/contracts.md`](../shared/contracts.md), with browser-safe DTOs in [`shared/contracts.ts`](../shared/contracts.ts). The user has authorized implementation and explicitly confirmed team sign-off on the amended contract. No application deployment or cloud configuration change is implied by this document.

| Component | Current source / evidence | Required target |
|---|---|---|
| Public contract | Versioned DTOs and schema-2 storage types verified; legacy types retained; user confirmed team sign-off | Dependent repository migrations may proceed |
| Shared helpers | Implemented immutable shot analyses, atomic receipt sets, 45-second fenced leases, strongly consistent reads, durable final keys, schema-aware serialization, latest-connection delivery and resume | Native artifact and live acceptance remain gated |
| Presign | Sequential indices 1–3, canonical analysis hashes, atomic equal-mean verdict with shot 3, signed conditional PUT, TTL-bound URLs, 409 conflicts | Kiosk and three-capture E2E consumer migration remain incomplete |
| Real processor entry point | Shared coordinator and Sharp-only session pipeline; no active inference, work writes, or counter; the abandoned Bedrock background-removal path is deleted, leaving only the single-photo diagnostic runner | Visual/hardware acceptance and compatible deployed replacement required |
| Reusable compositor | Existing normalization, hats, frame and cache integrated with three ordered contain slots on one 1200×3600 canvas; slots are detected from the frame art's transparent windows; create-only final writer | Linux arm64 native smoke and production visual approval remain outstanding |
| Dev stub | Three-photo contact sheet, stored aggregate verdict, shared recovery, 300-second cache, production refusal and 0–5000 ms delay | Independently built Node 24 bundle; native Lambda ZIP acceptance remains blocked on Linux tooling |
| Kiosk | Existing three-capture local-signing flow; detector not integrated | Analyze exact mirrored JPEGs, direct Lambda presign endpoint, signed headers, versioned results and resume |
| Deployed dev | Node.js 24/arm64; TTL and `connectionId-index` already enabled; code parity not established | Adopt identities as-is before separately approved target updates |

### Public and backend type boundaries

- Browser callers import DTOs with `import type` from `shared/contracts.ts`, never the AWS-bearing `shared/lib/index.ts` barrel. Face geometry is re-exported from `shared/hat-math/types.ts`; analysis/status/verdict/error types are reused from `shared/lib/types.ts`.
- `KioskMessage` requires `schemaVersion: 2`. `LegacyKioskMessage` retains the unversioned compatibility shape. `notifyKiosk` now validates and preserves schemaVersion on the wire, requires versioned messages for schema-2 sessions, and fetches the current connection immediately before delivery.
- `PhotoSessionItem` is a transitional reader shape; `ThreeShotSessionItem` requires schemaVersion, eventId and the per-shot map and disallows top-level analysis. DynamoDB dependency/client types are backend-only.
- Preserve the merged `setStatus`, `getSessionItem`, `notifyKiosk`, presign handler/validator, and stub dependency-injection APIs and result unions during their ordered migration. The presign service's existing API Gateway envelope named `PresignResponse` stays local; import the new public payload as `PresignPayload`.

### Three-capture handoff

1. Connect a lowercase UUID-v4 session with an optional event query parameter or the configured `DEFAULT_EVENT_ID`. New records initialize schema 2 and an empty shots map; reconnect preserves analysis, verdict, and status and renews the one-hour TTL without reviving expired records.
2. Retain the 5/10-second choice and three back-to-back captures. Decode and detect each exact mirrored JPEG; use shared usable-face scoring for that capture. Live-smoothed preview ratios do not replace still analysis. Retain native raw aspect ratio and the original scene background.
3. For each index 1, 2, 3, POST `{photoId,index,eventId,analysis,expiresIn?}` to `NEXT_PUBLIC_PRESIGN_URL`. Persist accepted canonical analysis/hash before signing `raw/{photoId}/{index}.jpg`. Earlier indices are required; identical retries are allowed while collecting; changed analysis is 409/`ANALYSIS_CONFLICT`; closed/missing/expired/out-of-sequence sessions are 409/`SESSION_UNAVAILABLE`.
4. On shot 3, atomically store `(r1+r2+r3)/3` and `verdictFor(mean)`, weighting captures equally regardless of face counts. Presign responses 1–2 omit verdict; response 3 carries the final aggregate verdict.
5. Upload preserved bytes with returned `Content-Type: image/jpeg` and `If-None-Match: *`. URL expiry defaults to 180 seconds, supports 60–300, and cannot exceed remaining session lifetime. A 412 is accepted only for the same client's retry of its same preserved capture; retakes after acceptance need a new session.
6. S3 arrivals add unique receipt-set members while collection stays connected. All three receipts/analyses allow a 45-second fenced finalizer lease; Lambda timeout is 30 seconds. Transient failures throw for retry, expired leases are reclaimable, and stale workers cannot commit terminal state. Retain durable done even if notification fails.
7. Compose the three slots detected from the frame art's transparent photo windows (`services/process-photo/src/compose/slots.ts`, scaled into canvas space as bounding boxes, then unioned across the nice and naughty pair) inside one opaque 1200×3600 canvas using contain, hats per capture, and a single final verdict overlay. A frame exposing anything other than three windows — or one legacy window, which is tiled into thirds — is a terminal `ASSET_MISSING`. Save `final/{photoId}.jpg` with JPEG content type, verdict/photoid/schemaversion metadata, `public, max-age=300`, and `If-None-Match: *`. A 412 triggers HEAD validation of identity/verdict/content metadata, never an overwrite. Missing or mismatched recovery metadata remains retryable and observable.
8. Replay terminal results through `{action:'resume',photoId}` after socket open/reopen, only for the stored current connection. Done/error messages require `schemaVersion:2`; done includes key and verdict, error includes the existing four processor error codes. HTTP-only conflict codes are not processor errors.

Validation retains the merged 32768-byte JSON limit, integer dimensions 1–16384, 1–20 faces, finite confidence 0–1, in-image five landmarks, noncoincident eyes, smile ratio 0–5, and bounded intersecting boxes. Add the 32-million-pixel cap and shared pose-usability checks without weakening existing bounds. Empty faces return 400/`NO_FACE`; entirely unusable or malformed analysis returns 400/`INVALID_ANALYSIS`.

### Ordered migration and operational gates

- Team sign-off is confirmed; shared coordination/resume, presign, real processor, and dev renderer repository migrations have passed their offline tests. The canonical contract specifies normalization/hash order, key/coordinate rules, errors, session fields, retention, and scoring. These checks do not clear upstream detector, native packaging, or live rollout gates.
- The observed dev WebSocket `$default` route invokes **disconnect**. Client resume must not be enabled until the tested `$default` integration points to connect's resume branch. Do not send during the `$connect` handshake.
- Update the E2E runner, fixtures, and client expectations together for three indexed uploads, omitted early verdicts, equal-mean final verdict, schema version, recovery, and 1200×3600 output. Existing single-photo E2E tests are not three-capture acceptance.
- Build Node.js 24/arm64 artifacts with bundled SDK/shared code and matching locked Linux Sharp dependencies for both renderers, with the archive entry at `index.handler`. The historical Node 20/external-SDK packaging examples below are not approved release artifacts.
- Keep as-is CloudFormation adoption separate from target updates; preserve endpoints, guest objects, effective legacy permissions, notifications, encryption, and runtime settings during import. TTL/GSI already exist in the observed dev deployment; do not recreate them. Production inventory remains unverified.
- Target S3 CORS allows exact kiosk origin, PUT, Content-Type and If-None-Match. HTTP API CORS separately allows POST and Content-Type. CORS is browser policy, not authentication; no browser credentials or shared API secret.
- Add seven-day `raw/` expiration only after reviewing existing raw/noncurrent-version impact. Cleanup is asynchronous; final/assets expiration is not added. Preserve private raw proxy and print listing/HEAD access under the actual approved kiosk identity.
- Preserve final-only CloudFront OAC and use a maximum 300-second cache. Self-host pinned licensed YuNet assets with the kiosk. Calibration, real-device detection speed and visual alignment are gates, not claims of completion. Do not silently substitute Haar.
- Adoption/deployment remain blocked on completed ownership/import inventory, host identity/origin, approved artifacts and change sets. Rollout pauses/drains uploads and async work before compatible backend/kiosk/trigger changes. Keep Bedrock rights while the deployed legacy handler still needs them.
- Non-410 notification failures remain observable without demoting done. After bounded async retries (target two, maximum event age one hour), recovery requires approved replay of one explicit session before TTL expires, never bulk recreation of analysis.
- Create-only final-write recovery requires `s3:GetObject` on `final/*` for both rendering processors because HEAD uses GetObject. The user approved this extension to the plan's original processor IAM matrix for the target policy design. No IAM policy or cloud configuration has been changed; applying the grant still requires the inventory and deployment gates.

### Local repository verification

These are offline service and composition checks, not native Linux, browser, calibration, or deployed-system acceptance:

| Check | Result |
|---|---|
| `shared/lib` typecheck, tests, build | Passed; 109 tests, including real conditional-expression tests against local in-memory Dynalite |
| `services/presign` typecheck, tests, build | Passed; 69 tests; 16 retained runner tests still describe the historical single-photo harness |
| `services/process-photo` typecheck, tests, build | Passed; 107 tests, including three-panel rendering, hats/frame order and recoverable final writes; legacy module tests retained |
| `services/process-photo-stub` typecheck, tests, build | Passed; 38 tests, including real three-photo JPEGs, stored verdict, production refusal, concurrency and crash recovery |
| `shared/scoring` / `shared/hat-math` typecheck and tests | Passed; 49 / 30 tests; geometry/scoring thresholds unchanged |
| WebSocket connect / disconnect tests and bundles | Passed; 31 / 13 tests; no route deployment implied |
| Renderer production-dependency audit | Zero reported vulnerabilities after exact Sharp 0.35.6 upgrade; test-tooling advisories remain |
| Artifact script syntax, source/lock validation and rejection gates | Passed locally; rejects x64, unknown services, unpinned images and unavailable Docker before installation/build |
| Five service bundle imports and dependency graphs | Passed on the local Node 24 host; only Node built-ins/Sharp remain external, with no contributed legacy Bedrock/strip compositor modules |
| Artifact manifest JSON Schema | Draft 2020-12 compilation passed with AJV CLI 5.0.0; no generated manifest or artifact hashes validated yet |
| Linux arm64 artifacts and native smoke | Not completed: Docker is unavailable; no release ZIP/hash acceptance claimed |
| Browser bundle of `shared/contracts.ts` | Zero runtime code/dependencies |
| Compiled library and public-contract imports | Passed |
| Technical document provenance | Copy differs only by the 28-line amendment prefix; original untouched |
| Development/production inventory JSON Schema validation | Passed; statuses remain partial/unavailable, not deployment-ready |

The shared build emits ESM under `shared/lib/dist/lib/`, with public contracts at `shared/lib/dist/contracts.js` and referenced geometry declarations under `dist/hat-math/`. Its widened root contains the type-only imports, and `noEmitOnError` prevents generated output leaking beside sources on a failed build. All five service bundles target Node 24 and include SDK/shared code; only Sharp and Node built-ins remain runtime dependencies. The stub's print-metadata compatibility test resolves `server-only` from the actual kiosk importer and still requires kiosk dependencies installed.

The patched Sharp release uses named type exports; the renderer and retained diagnostic type annotations were updated without changing geometry. Image-heavy legacy pipeline tests use a 15-second local assertion timeout after measured 5-second overruns; this does not change the 30-second target Lambda timeout or 45-second lease. The historical runner's early-result mock now uses its socket's session ID instead of a previous request's mutable ID. The generated hat-math comparison normalizes only CRLF/LF so Windows checkout formatting cannot conceal or falsely report source drift.

### Local artifact authoring interface

`infra/scripts/build-artifacts.sh` and `infra/artifact-manifest.schema.json` exist; the real processor's package script delegates to this workflow. Use `bash infra/scripts/build-artifacts.sh --validate` for non-mutating source/lock checks. Build mode requires Docker, Python, Node 24, and an explicitly selected local image reference in the form `public.ecr.aws/lambda/nodejs@sha256:<verified-digest>` supplied through `--image` or `LAMBDA_BUILD_IMAGE`; no digest is guessed and no implicit image pull occurs. `--service process-photo-stub` selects the independent stub artifact. Only the approved arm64 target is enabled.

The authored workflow installs each package from its lockfile, runs offline prerequisites, bundles each handler, checks runtime imports, installs lock-matched Linux glibc/arm64 Sharp, and packages only Sharp's resolved native closure alongside `index.mjs`. A network-isolated, read-only Lambda-image container must import every selected handler and compose a JPEG before a ZIP/manifest is accepted. Artifacts are retained in unique ignored `infra/.build/artifacts/run-*` directories with SHA-256, commit, runtime, architecture and smoke-image evidence. ZIP entries have fixed timestamps and sorted paths; bit-identical archives also require the same Python/zlib toolchain. `--allow-dirty` permits local verification only and marks every artifact `sourceDirty`; such artifacts must not be deployed or promoted. The full packaging path has not run in this environment and remains an acceptance blocker, not a completed release.

Contract acceptance: the user explicitly confirmed the required team sign-off on behalf of the relevant owners. Dependent repository migrations may proceed. Deployment and unfinished upstream prerequisites remain subject to the additional gates above.

## Retained merged single-photo baseline (historical)

Sections 1–10 below document the pre-amendment merged service behavior and former handoffs. Their single-photo requests, unversioned messages, one-day cache, copy-only stub, broad example IAM ARNs, and deployment commands are historical, not target instructions or evidence of the deployed release. The amendment above and `shared/contracts.md` govern new implementation.

## 1. Scope and owned deliverables

This document specifies the v2 backend deliverables owned by Justine in `arcus-photobooth-system` (X-Mas Edition) and the handoffs to Ryan (infrastructure), Ethan (kiosk), Lawrence (`services/process-photo` and `shared/scoring`), and Tom (`/print` and assets). Justine owns the shared DynamoDB and WebSocket state library (`shared/lib`), WebSocket lifecycle handlers (`services/ws-connect`, `services/ws-disconnect`), upload presigning and analysis validation (`services/presign`), the development S3 processor stub (`services/process-photo-stub`), and the end-to-end integration test runner.

### Files implemented

Shared backend library (`shared/lib`):

- `shared/lib/index.ts`: Barrel exports for shared types, photo ID helpers, DynamoDB status transitions, and WebSocket notifications.
- `shared/lib/types.ts`: Merged TypeScript types and runtime guards. The amendment now re-exports canonical Face geometry and public DTOs, adds the schema-2 storage shape, and names the unversioned message `LegacyKioskMessage`; runtime consumers remain unmigrated.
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
- `services/presign/test/e2e-runner.mjs`, `services/presign/test/e2e-runner.d.mts`, `services/presign/test/shims.d.ts`: Live E2E test runner and type declarations.

Development processor stub (`services/process-photo-stub`):

- `services/process-photo-stub/src/index.ts`: S3-triggered development stub Lambda. Validates `BUCKET_NAME`, `TABLE_NAME`, `WS_ENDPOINT`, and optional `STUB_DELAY_MS`, filters records to `BUCKET_NAME` and `raw/{photoId}.jpg`, claims `processing`, loads stored `analysis` and `verdict`, waits `STUB_DELAY_MS` milliseconds, copies `raw/{photoId}.jpg` to `final/{photoId}.jpg` with `MetadataDirective: "REPLACE"`, `ContentType: "image/jpeg"`, `CacheControl: "public, max-age=86400"`, and `Metadata: { verdict }`, marks `done`, and calls `notifyKiosk`.
- `services/process-photo-stub/package.json`, `services/process-photo-stub/package-lock.json`, `services/process-photo-stub/tsconfig.json`, `services/process-photo-stub/tests/handler.test.ts`: Service manifest, `esbuild` build script (`dist/index.mjs`), lockfile, TypeScript config, and offline Vitest suite.

Frame assets and contracts:

- `assets/frames/default/nice.png`, `assets/frames/default/naughty.png`: The 1200x3600 transparent PNG verdict frames both processors load, verified by `services/presign/test/assets.test.ts`. Frame art is not per-event: the key is pinned to the `default` folder, so no other frame or background folder under `assets/` is read by any service.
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

The merged single-photo `process-photo-stub` notifies through `notifyKiosk` in `shared/lib`. The active real `process-photo` handler has not been migrated to that helper.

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
7. Upload the hat and verdict frames to `assets/hats/santa.png`, `assets/frames/default/nice.png`, and `assets/frames/default/naughty.png`. The folder is always `default`; frames are not resolved per event.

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
2. Supply production 1200x3600 transparent PNG frames at `assets/frames/default/nice.png` and `assets/frames/default/naughty.png`, plus the 818x671 transparent hat asset at `assets/hats/santa.png`. The `default` folder is the only one the processors read, so a re-skin replaces those two files rather than adding an event folder. Each frame must expose three fully transparent (alpha 0) photo windows; artwork may overlap a window's edges, since the compositor uses each window's bounding box. Both frames of a pair must expose the same number of windows — they need not be pixel-identical, because photos are laid out on the union of the two. Frames exported at any other size are stretched to fit the canvas.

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
