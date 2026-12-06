# `services/process-photo`

Photobooth image processing Lambda service:
**S3 shot event → three-shot session coordinator → Sharp compositing (hats → session layout → verdict frame) → S3 upload → WebSocket notification**.

Part of the **ARCUS Photobooth System**.

> **No background removal.** This service does not call Bedrock, Rekognition, or any
> other cutout model. The guest's real background is preserved end to end: captures are
> contain-fitted into their slots without cropping, and only the hat and the frame are
> drawn on top. The legacy Bedrock client, strip compositor and `work/` cutout plumbing
> have been deleted from the source tree.

---

## Architecture Flow

```mermaid
sequenceDiagram
    autonumber
    actor Guest as Kiosk / Guest
    participant S3 as Amazon S3 (raw/{photoId}/{1,2,3}.jpg)
    participant Lambda as process-photo Lambda
    participant DDB as DynamoDB (three-shot session item)
    participant WS as API Gateway WebSocket

    Guest->>S3: Upload each accepted capture
    S3->>Lambda: ObjectCreated event per shot
    Lambda->>DDB: Claim shot slot (lease) and store per-shot analysis
    Note over Lambda,DDB: Smile ratio per shot; verdict is derived upstream<br/>by services/presign and stored on the session item
    Lambda->>S3: Read raw/{photoId}/{1,2,3}.jpg (after shot 3)
    Lambda->>Lambda: normalizeRawPhoto (EXIF orientation + landmark alignment)
    Lambda->>Lambda: applyHats per shot (Santa hat on every detected face)
    Lambda->>Lambda: composeSessionPhotos (three shots on the 1200x3600 canvas)
    Lambda->>Lambda: applyFrame with the session verdict (nice / naughty)
    Lambda->>S3: PutObject final/{photoId}.jpg (image/jpeg, If-None-Match: *)
    Lambda->>DDB: Mark session done
    Lambda->>WS: PostToConnection { schemaVersion: 2, status: "done", key, verdict }
    WS-->>Guest: Kiosk renders the framed three-shot photo
```

---

## Pipeline Stages

| # | Stage | Implementation | Notes |
|---|---|---|---|
| 1 | Handler triggered by S3 ObjectCreated on `raw/{photoId}/{1\|2\|3}.jpg` | `src/index.ts` (`createProcessPhotoHandler`) | Thin adapter binding Sharp-only deps to the shared coordinator |
| 2 | Shot ordering, leases, retries and duplicate recovery | `shared/lib` (`createThreeShotHandler`) | Shared with `services/process-photo-stub` |
| 3 | Read and validate each accepted capture | `src/s3.ts` (`readSessionRawPhoto`), `src/session-pipeline.ts` (`validateSessionRawPhoto`) | JPEG only; dimensions must match the stored analysis |
| 4 | Orientation + landmark normalization | `src/normalize.ts` (`normalizeRawPhoto`) | No pixel content is replaced |
| 5 | Smile scoring → verdict | `shared/scoring` (`computeSmileRatio`, `aggregateRatio`, `verdictFor`) | Applied by `services/presign` at accept time; the session mean must equal the stored `smileRatio` |
| 6 | Santa hat on every detected face | `src/compose/apply-hats.ts` (`applyHats`) | Per shot, before layout |
| 7 | Three shots appended onto the canvas | `src/session-layout.ts` (`composeSessionPhotos`) | 1200×3600; the three slots come from the frame art (see Assets), `fit: 'contain'` so nothing is cropped and backgrounds stay intact |
| 8 | Verdict frame overlaid once | `src/compose/apply-frame.ts` (`applyFrame`, `photoFit: 'canvas'`) | `assets/frames/default/{nice\|naughty}.png` |
| 9 | Encode final JPEG | `src/session-pipeline.ts` | mozjpeg, quality 90 |
| 10 | Write `final/{photoId}.jpg` | `src/s3.ts` (`saveFinalJpegToS3`) | `If-None-Match: *` keeps retries from overwriting |
| 11 | Notify the kiosk, ignore `GoneException` | `src/websocket.ts` (`notifySessionResult`) | schemaVersion 2 `done` / `error` messages |

---

## Assets

| Asset | Key | Loaded by |
|---|---|---|
| Santa hat | `assets/hats/santa.png` | `src/compose/assets.ts` (`HAT_KEY`) |
| Nice frame | `assets/frames/default/nice.png` | `src/compose/assets.ts` (`frameKey`) |
| Naughty frame | `assets/frames/default/naughty.png` | `src/compose/assets.ts` (`frameKey`) |

Assets are cached in memory across warm invocations. A missing hat or frame raises
`ASSET_MISSING` (terminal); permission and network failures stay retryable.
No background assets are read by this service.

Frame keys are pinned to the `default` folder (`FRAME_EVENT`) and are not derived from the
session's `eventId`. The event id still validates and still routes the session item, but a
session that arrives under any other event renders with the same nice/naughty pair instead
of failing on a frame set that was never uploaded.

### Photo windows come from the frame art

`src/compose/slots.ts` finds the photo slots at load time instead of hardcoding them:
it reads the frame PNG, flood-fills the fully transparent (alpha 0) regions, keeps the
large ones, and scales their bounding boxes into the 1200×3600 canvas.

A window is its bounding box, not its exact transparent shape. Real artwork hangs
garland, bows and cookies over the edges of an opening, and the frame is composited on
top of the photos, so the overlap simply covers a few photo pixels.

| Frame art | Result |
|---|---|
| Exactly three windows | Used as authored, top to bottom |
| One large window (legacy art) | Tiled into three equal stacked slots |
| Anything else | Terminal `ASSET_MISSING` |

The nice and naughty frames of one event must expose the same *number* of windows. They
need not be pixel-identical: the session lays photos out on the union of both, so a
tighter opening never lets the contain background show beside a photo. Frames are
resized to the canvas with `fit: 'fill'`, so art should be authored at 1200×3600; other
sizes are stretched.

---

## Lambda Sizing & Tuning

| Configuration | Value | Rationale |
|---|---|---|
| **Runtime** | Node.js 24 (`nodejs24.x`) | The esbuild bundle targets `node24` |
| **Architecture** | `arm64` (Graviton) | Faster Sharp/libvips work, lower cost |
| **Memory** | `2048 MB` (minimum `1536 MB`) | Sharp scales with vCPU; 1769 MB+ earns a full second core |
| **Timeout** | No longer Bedrock-bound | The old 60 s figure existed to absorb 5–25 s of Bedrock inference; Sharp-only compositing of a full session completes in well under a second, so the timeout can now be set by deployment policy |
| **Ephemeral Storage** | `512 MB` (default) | Everything runs in memory buffers |

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `BUCKET_NAME` | Yes | - | Photobooth S3 bucket |
| `TABLE_NAME` | Yes | - | DynamoDB three-shot session table |
| `WS_ENDPOINT` | Yes | - | API Gateway WebSocket **management** endpoint (`https://`, not `wss://`) |
| `DEFAULT_EVENT_ID` | No | `default` | Legacy diagnostic-config fallback; the active handler reads `eventId` from the session item, and frame keys never use it |

`getProcessorConfig()` throws unless the three required variables are present.

---

## Available Commands

```bash
# 1. Run all unit & integration tests
npm test

# 2. Verify TypeScript type checking
npm run typecheck

# 3. Build the Lambda bundle with esbuild
npm run build

# 4. Local hat/frame compositing harness and preview server
npm run compose:harness
npm run compose:preview

# 5. Package the Lambda zip with Linux native Sharp binaries
npm run package        # arm64 (default)
npm run package:x64    # x64
```

`infra/scripts/build-artifacts.sh` asserts the built bundle contains no legacy
processing module, so a re-introduced background-removal path fails the artifact build.
