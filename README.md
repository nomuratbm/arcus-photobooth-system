# arcus-photobooth-system: X-Mas Edition
 
A holiday photobooth that watches the guest live, measures how wide they are smiling, and returns a finished picture with a Santa hat on their head and a frame that says whether they are on the **Nice** list or the **Naughty** list. Only the frame differs between the two outcomes; the hat goes on everyone. There is no manual editing by staff or guests.
 
Built by the AWS Student Builder Group ARCUS.
 
## How it works
 
Face detection runs on the kiosk itself using OpenCV.js in a Web Worker, so guests see their Santa hat and a live smile meter while they pose. When the photo is taken, the kiosk sends the photo and a few landmark coordinates to AWS. An event-driven AWS Lambda draws the hats and the verdict frame with Sharp and pushes the finished image back to the kiosk over a WebSocket. There is no cloud AI service.
 
Two targets, both to be confirmed by measurement on the real kiosk: the live preview updates about 10 times per second or better, and the finished photo returns within a few seconds (the v1 target was 10 to 15 seconds).
 
1. The kiosk opens a WebSocket to the API Gateway and registers a photo ID.
2. The camera feed runs through OpenCV.js in a Web Worker. Each frame yields the faces and their landmarks; the app draws a Santa hat on every face and shows a live smile meter.
3. The smile ratio (mouth width divided by eye distance) is smoothed over about one second and compared with a threshold, so the guest sees Nice or Naughty update live.
4. After the 10-second countdown the kiosk captures a full-resolution still, detects the faces on it, and calls the presign Lambda with the landmarks and smile ratio.
5. The presign Lambda validates the data, stores it in DynamoDB, and returns a presigned S3 URL. The kiosk uploads the photo to `raw/{photoId}.jpg`.
6. The S3 upload event triggers the processing Lambda. It reads the landmarks from DynamoDB, draws hats with Sharp using the same placement math as the live preview, overlays the Nice or Naughty frame, and writes `final/{photoId}.jpg`.
7. The Lambda notifies the kiosk over the WebSocket with the image key and the verdict, and the kiosk displays the final photo from CloudFront.
 
## Tech stack
 
| Layer | Technology | Role |
|---|---|---|
| Frontend | Next.js (React) | Camera capture, live hat overlay and smile meter, upload, result and verdict display, admin print page |
| Face analysis | OpenCV.js (WebAssembly) in a Web Worker on the kiosk | Face detection and landmarks on every frame |
| Storage | Amazon S3 | Raw and final photos, frame and hat assets |
| Processing | AWS Lambda (Node.js) with Sharp | Hat and frame compositing only; no detection |
| Realtime | API Gateway WebSocket API | Pushes the result to the kiosk |
| State | Amazon DynamoDB | Maps photo ID to WebSocket connection ID, status and face analysis |
| Delivery | Amazon CloudFront (S3 origin with Origin Access Control) | Serves the final image from `final/` only |
| Infrastructure | AWS CloudFormation | Automates deployment of the backend |
 
## What changed from v1
 
| Area | v1 | v2 |
|---|---|---|
| Background | Removed with Bedrock and replaced | Not touched; the guest's real background stays |
| Face intelligence | None | OpenCV.js on the kiosk, live |
| Overlay | One frame and background per event | Santa hat on every face, plus a Nice or Naughty frame |
| Processing Lambda | Bedrock call plus Sharp | Sharp only, reads landmarks from DynamoDB |
| Presign Lambda | Returns an upload URL | Also validates and stores the face analysis |
| Result message | `done` and image key | `done`, image key and verdict |
| Prerequisites | Bedrock model access in the region | A kiosk browser that runs WebAssembly fast enough (to be tested) |
 
## Routes
 
| Route | Purpose |
|---|---|
| `/` | Public kiosk page. Live camera view with hat overlay and smile meter. Pressing "Take photo" starts a 10-second timer, captures the photo, then triggers processing. |
| `/print` | Admin-gated page. Admins can view and print the processed photos from S3, with a Nice or Naughty badge on each. |
 
## Repository structure
 
```
arcus-photobooth-system/
├── infra/                  # CloudFormation templates and deploy scripts
│   ├── main.yaml
│   ├── stacks/             # storage, realtime, processing, delivery
│   ├── parameters/         # dev.json, prod.json
│   └── scripts/deploy.sh
├── apps/
│   └── kiosk/              # Next.js kiosk app
│       ├── app/print/      # Admin print page
│       └── lib/
│           ├── vision/     # OpenCV.js build, worker, detectFaces, hints
│           └── overlay/    # Live hat overlay on the video
├── services/
│   ├── process-photo/      # Processing Lambda (Sharp compositing)
│   ├── process-photo-stub/ # Dev-only fake processor for early integration
│   ├── ws-connect/         # $connect Lambda
│   ├── ws-disconnect/      # $disconnect Lambda
│   └── presign/            # Presigned upload URL Lambda (validates analysis)
├── shared/
│   ├── contracts.md        # Keys, DB item, message formats, Face object
│   ├── scoring/            # Smile ratio, verdict, threshold config
│   ├── hat-math/           # computeHatTransform
│   └── lib/                # setStatus, notifyKiosk
├── assets/
│   ├── frames/default/     # nice.png, naughty.png (the only frame set the Lambdas load)
│   └── hats/               # santa.png
└── docs/                   # Tech document v2
```
 
## Shared code
 
Three small pure-TypeScript modules are written once and used by both the kiosk and the Lambdas, so the live preview and the final image can never disagree.
 
| Module | Functions | Used by |
|---|---|---|
| `shared/scoring` | `computeSmileRatio(face)`, `aggregateRatio(faces)`, `verdictFor(ratio)`, plus a config file holding the threshold | Kiosk (live meter), presign Lambda (verdict) |
| `shared/hat-math` | `computeHatTransform(face)` returns hat center, width and rotation | Kiosk (canvas preview), processing Lambda (Sharp) |
| `shared/contracts.md` | Keys, DynamoDB item, message formats, the Face object | Everyone |
 
`shared/lib` holds `setStatus` (DynamoDB status transitions) and `notifyKiosk` (`PostToConnection`, with `GoneException` ignored), used by the Lambdas.
 
A `Face` is a plain object in the pixel coordinates of the image it was detected on: bounding box, confidence, both eye centers, nose tip and both mouth corners. Left and right always mean left and right as seen in the image.
 
## Shared contracts
 
### S3 keys
- `raw/{photoId}.jpg`: original guest photo
- `final/{photoId}.jpg`: finished composited photo, with the verdict (`nice` or `naughty`) as S3 object metadata
- `assets/frames/default/nice.png`, `assets/frames/default/naughty.png`: verdict frames. Frame art is not per-event; the processors always read the `default` folder.
- `assets/hats/santa.png`: Santa hat
 
### Presign request
```json
{ "photoId": "...", "analysis": { "width": 1200, "height": 1600, "smileRatio": 0.0, "faces": [] } }
```
`width` and `height` are the pixel size of the photo that will be uploaded.
 
### DynamoDB item
| Field | Description |
|---|---|
| `photoId` | Partition key |
| `connectionId` | WebSocket connection ID |
| `status` | `connected`, `processing`, `done`, or `error` |
| `analysis` | Face analysis as sent, validated by the presign Lambda |
| `verdict` | `nice` or `naughty`, derived by the presign Lambda from `smileRatio` and the shared threshold |
| `ttl` | Expiry, one hour after connect |
 
### WebSocket messages to the kiosk
```json
{ "status": "done", "key": "final/{photoId}.jpg", "verdict": "nice" }
{ "status": "error", "code": "NO_FACE", "message": "..." }
```
Error codes: `NO_FACE`, `INVALID_ANALYSIS`, `ASSET_MISSING`, `INTERNAL`.
 
### Final image URL
The kiosk builds the image URL from the WebSocket `key`:
`https://{CLOUDFRONT_DOMAIN}/{key}`
Example: `https://dxxxx.cloudfront.net/final/{photoId}.jpg`
 
### Image sizes
The final image is a 1200 by 1600 portrait JPEG. Frames are transparent PNGs of exactly that size. The hat is a tightly cropped transparent PNG whose brim is centered along its bottom edge.
 
### Environment variables
| Variable | Used by |
|---|---|
| `BUCKET_NAME` | process-photo, presign, kiosk server routes |
| `TABLE_NAME` | process-photo, ws-connect, ws-disconnect, presign |
| `WS_ENDPOINT` | process-photo (for `PostToConnection`) |
| `CLOUDFRONT_DOMAIN` | kiosk (`NEXT_PUBLIC_CLOUDFRONT_DOMAIN`), end-to-end test script |
 
## Smile scoring
 
The verdict depends only on how wide the smile is.
 
- **Ratio:** `smileRatio = distance(mouthLeft, mouthRight) / distance(leftEye, rightEye)`, in pixels. Dividing by the eye distance makes the score independent of how close the guest stands.
- **Smoothing:** the live ratio is the median over about the last second of frames. The same smoothed value is sent with the photo.
- **Verdict:** `nice` if the ratio is at or above a threshold, otherwise `naughty`. The threshold lives in a shared config file used by the kiosk and the presign Lambda, so it can change without code edits and both always agree.
- **Turned faces:** the detector reports no pose, so a turned face is flagged from the nose offset relative to the eye midpoint. Its ratio is not used and the guest is asked to face the camera.
- **Several faces:** every face gets a hat. The verdict comes from the mean ratio across usable faces, so a group gets one frame.
- **Calibration:** the threshold is chosen by recording the ratio for clear smiles, closed-mouth smiles and neutral faces on the sample photo set.
 
## Processing Lambda steps
 
1. Read the S3 event, derive the photo ID from the key, and set the status to `processing`.
2. Read the analysis and verdict from DynamoDB. If they are missing, fail with `INVALID_ANALYSIS`.
3. Read the raw photo from S3 and auto-orient it. If its size differs from the analysis width and height, scale the landmarks to match.
4. Draw a Santa hat on every face using `computeHatTransform` and Sharp, in one composite call.
5. Fit the image to the output size and overlay the frame for the verdict, so the frame sits on top of everything.
6. Write `final/{photoId}.jpg` with the verdict metadata. The key comes from the photo ID, so a retried event overwrites rather than duplicates.
7. Set the status to `done`, look up the connection ID and send the result with `PostToConnection`. Ignore `GoneException`, which means the kiosk disconnected.
8. On any failure, set the status to `error` and send an error message with a code so the kiosk never waits forever.
 
Suggested starting settings: 1 GB memory and a timeout of 30 seconds, then tune from measured timings.
 
## Privacy and fairness
 
- Detection runs on the kiosk. Only the photo and a handful of landmark coordinates are uploaded, and no AWS AI service is involved.
- The pipeline detects faces; it never tries to identify anyone.
- The kiosk shows a short notice before capture and labels the result as for fun, based only on smile width.
- `raw/` objects expire automatically after a short retention period set by the team, and DynamoDB items expire through the TTL.
- Smile width differs between people, so the retake button is always available and the result screen never describes the verdict as a judgment of the person.
 
## Team
 
| Member | Area | Folder |
|---|---|---|
| Ethan | Kiosk app flow, live smile meter and hints | `apps/kiosk` |
| Tom | Print page, creative assets, sample photo set, threshold calibration | `apps/kiosk/app/print`, `assets/` |
| Justine | Realtime and state backend, presign with analysis, shared helpers, stub, end-to-end test | `services/ws-*`, `services/presign`, `shared/lib` |
| Lawrence | Processing Lambda and the shared smile scoring module | `services/process-photo`, `shared/scoring` |
| Isaac | Face detection with OpenCV.js: build, worker, live speed | `apps/kiosk/lib/vision` |
| Lleyton | Hat math, live overlay, Sharp compositing | `shared/hat-math`, `apps/kiosk/lib/overlay`, `services/process-photo/src/compose` |
| Ryan | Infrastructure (CloudFormation) | `infra` |
 
## Getting started
 
### Prerequisites
- Node.js (LTS)
- AWS CLI configured with an account that can deploy the stacks
- Access to the chosen AWS region
- A kiosk browser that runs WebAssembly fast enough for live detection (test on the real device early)
 
### Deploy the backend
```bash
cd infra
./scripts/deploy.sh dev
```
The stack outputs the bucket name, table name, WebSocket URL, presign endpoint URL, and CloudFront domain. The event ID and the `raw/` retention days are stack parameters. The dev-only stub processor is deployed behind a parameter.
 
### Run the kiosk locally
```bash
cd apps/kiosk
npm install
cp .env.example .env.local   # fill in values from the stack outputs
npm run dev
```
 
## Contributing
 
- Work inside your own folder; discuss changes to `shared/contracts.md` with the whole team first.
- Use feature branches and open a pull request into `main`.
- Do not commit AWS credentials or `.env` files.
 
## Known risks
 
- The OpenCV.js detector is the riskiest piece. Prebuilt builds may lack the YuNet face detector, and a custom build takes time. Run this spike first; the Haar fallback keeps the project moving.
- Kiosk hardware may be too slow for smooth live detection. Test on the real device early and lower the detection resolution or rate if needed.
- Five landmarks are noisy, so the smile threshold may not feel fair until it is smoothed and calibrated on real faces.
- The preview and the final image must match. Both use the shared hat and scoring modules; a test feeds the same face to both.
- The Lambda trusts landmarks sent by the kiosk. The presign Lambda validates ranges and counts, which is enough for a controlled kiosk.
- OpenCV.js is a large download. Bundle it with the app and cache it.
- Hats can land wrongly on tall hair, tilted heads, faces near the top edge, and very small faces in groups. Test with a varied sample set.
- Sharp must be built for the Lambda runtime (Linux, matching the chosen CPU architecture).
- The S3 trigger must be filtered to `raw/` so writing to `final/` does not retrigger the Lambda.
- CloudFront must only be allowed to read `final/*`. Do not expose `raw/` or `assets/`.
- A retried event overwrites `final/{photoId}.jpg` at the same key, so CloudFront could serve a cached older copy. This is rare, but invalidate the path or lower the TTL if it happens.