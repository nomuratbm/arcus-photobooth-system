> **Three-capture amendment — authoritative for implementation**
>
> This copy preserves the supplied technical document below. The original remains unchanged under `todo/`. Where the original conflicts with this amendment, use this amendment and [`shared/contracts.md`](../shared/contracts.md); browser DTOs are in [`shared/contracts.ts`](../shared/contracts.ts). The user authorized implementation and explicitly confirmed the required team sign-off; deployment and upstream readiness gates remain separate.
>
> - Every session has **three captures**, not one. Retain the 5/10-second countdown choice. Each raw JPEG retains its native aspect ratio and real background. The final canvas is **1200×3600 containing all three**, not a resized legacy tall strip.
> - Raw keys are `raw/{photoId}/{1|2|3}.jpg`; one lowercase UUID v4 identifies the whole session. The final key stays `final/{photoId}.jpg`. New processing writes no `work/` objects.
> - Each request is `{photoId,index,eventId,analysis,expiresIn?}`. Validate and store immutable per-shot analysis plus its canonical SHA-256 hash sequentially before signing. Identical retries are accepted while collecting; changed analysis is 409/`ANALYSIS_CONFLICT`; missing, expired, closed, mismatched-event or out-of-sequence sessions are 409/`SESSION_UNAVAILABLE`.
> - Validation preserves 32768-byte JSON, dimensions 1–16384, 1–20 faces, bounded intersecting boxes, five finite in-image landmarks, noncoincident eyes, confidence 0–1 and smile ratio 0–5; add a 32-million-pixel limit and shared pose-usability checks. Empty faces are 400/`NO_FACE`; malformed or entirely unusable analysis is 400/`INVALID_ANALYSIS`.
> - Analyze the **exact mirrored JPEG** retained for upload/retry, not preview landmarks or the smoothed live ratio. Live landmarks remain unmirrored; the preview overlay mirrors once. Use the shared usable-face mean per capture, then `(r1+r2+r3)/3` for the final verdict, weighting captures equally regardless of face counts. Presign verdict is absent for shots 1–2 and aggregate-only for shot 3.
> - Require signed `Content-Type: image/jpeg` and `If-None-Match: *`. URL lifetime defaults to 180 seconds, supports 60–300 and is bounded by session TTL. A 412 is success only when retrying this client's same preserved capture. After acceptance, retakes use a new session.
> - Schema-2 sessions include eventId, per-shot analysis/hash, a nonempty received-index string set when present, final mean/verdict/key, and fenced lease fields. Collection stays `connected`; only all three receipts allow `processing`. A 45-second lease with a 30-second Lambda timeout prevents concurrent finalizers. Transient failures throw and remain recoverable; terminal invalid input persists a typed error. Stale workers cannot commit newer state.
> - Normalize and hat all three captures, then contain them in ordered slots on an opaque 1200×3600 canvas; overlay the verdict frame once, last. The slots are not hardcoded: they are detected from the frame art's three fully transparent photo windows at asset-load time (a single-window legacy frame is tiled into thirds; any other count is a terminal `ASSET_MISSING`). Preserve scene backgrounds. Write final JPEG verdict/session/schema metadata and `Cache-Control: public, max-age=300` using create-only PUT. On 412, verify the existing object's metadata through HEAD; the user approved scoped `s3:GetObject` on `final/*` for both processors as an additional target IAM requirement. No grant has been applied; inventory and deployment approval remain required.
> - Persist done before notifying the latest connection. Messages require `schemaVersion:2`. Send `{action:'resume',photoId}` after socket open/reopen; replay terminal results only to the session's current connection. Reconnect preserves data and renews one-hour TTL without reviving expired records. Disconnect removes only the matching connection, not the record. Ignore 410 without demoting done; surface other notification failures. Bounded retries require approved explicit replay after exhaustion and before TTL expiry.
> - The development stub now renders a three-photo framed contact sheet using the **stored aggregate verdict**, extending the merged copy-only service. It omits hats, shares coordination/recovery and the real layout, refuses production, and bounds its delay to 0–5000 ms (default 2000). Only one processor may own the raw trigger; no deployed trigger has been changed.
> - YuNet must use licensed, pinned, self-hosted OpenCV/model artifacts with recorded versions and hashes. A custom build may be needed. **No silent Haar fallback** or cloud inference substitution is authorized. Calibration and real-kiosk speed/preview-final alignment are still unverified prerequisites; existing thresholds are not evidence of calibration.
> - CloudFront serves **final photos only**, never detector binaries, raw, work or assets. Host detector files with the kiosk. Preserve private admin raw access and print listing/HEAD access under the actual kiosk-host identity.
> - Raw objects expire after **seven days**, asynchronously, only after approval of effects on existing raw objects and any noncurrent versions. Do not add final/assets expiration or promise final photos disappear after seven days. DynamoDB TTL is separate.
> - CORS is browser policy, **not authentication**. Use the exact approved origin; HTTP API permits POST/Content-Type and S3 separately permits PUT/Content-Type/If-None-Match. No browser AWS credentials or API secret.
> - Target Node.js 24/arm64 artifacts bundle SDK/shared dependencies and matching locked Linux Sharp for both renderers. Adopt existing AWS identities and as-is configuration before separate approved updates. No deployment, IAM removal, lifecycle change or upload is authorized by this document alone.
>
> **Current implementation distinction:** repository source now integrates shared three-shot coordination, immutable sequential presigning, versioned notifications/resume, and real/stub 1200×3600 renderers. The active real handler is Sharp-only; the abandoned Bedrock background-removal path has been deleted, leaving only the single-photo diagnostic runner (`services/process-photo/src/pipeline.ts`). Both renderers pin Sharp 0.35.6. Detector/calibration, kiosk migration, native Linux artifact verification, and adoption/rollout remain incomplete. The observed development WebSocket `$default` still invokes disconnect; do not send resume until its tested route migration is deployed. See [`backend-integration.md`](backend-integration.md) for actual local evidence and operational gates.
>
> **Contract acceptance:** the user confirmed the required team sign-off on behalf of the relevant owners, clearing dependent repository migrations. Production mapping, approved host identity/origin, complete adoption inventory, artifacts/change sets, alert delivery and maintenance/rollback approval remain separate gates.

---

## Supplied technical document (historical, preserved below)

# **arcus-photobooth-system: X-Mas Edition**

## **1\. Executive Summary**

The photobooth is a holiday kiosk that watches the guest live, measures how wide they are smiling, and returns a finished picture with a Santa hat on their head and a frame that says whether they are on the **Nice** list or the **Naughty** list. Only the frame differs between the two outcomes; the hat goes on everyone.

Face detection runs on the kiosk itself using OpenCV in the browser, so guests see their Santa hat and a live smile meter while they pose. When the photo is taken, the kiosk sends the picture and a few landmark coordinates to AWS. A Lambda function draws the hat and the verdict frame with Sharp and pushes the finished image back over a WebSocket. There is no manual editing and no cloud AI service.

Two targets, both to be confirmed by measurement on the real kiosk: the live preview updates about 10 times per second or better, and the finished photo returns within a few seconds (the v1 target was 10 to 15 seconds).

## **2\. The Problem**

Holiday photobooths usually hand every guest the same overlay. A personalized, playful result (a verdict plus a hat that sits correctly on each head) normally needs manual editing, or a cloud round trip that cannot react while the guest is still posing.

## **3\. The Solution**

The kiosk does the fast, visual work live in the browser (find the face, show the hat, show the smile meter), while a small event-driven AWS pipeline produces the final framed image and delivers it for display and printing.

**How it works**

1. The kiosk opens a WebSocket to API Gateway and registers a photo ID.  
2. The camera feed runs through OpenCV.js in a Web Worker. Each frame yields the faces and their landmarks; the app draws a Santa hat on every face and shows a live smile meter.  
3. The smile ratio (mouth width divided by eye distance) is smoothed over about one second and compared with a threshold, so the guest sees Nice or Naughty update live.  
4. After the 10-second countdown the kiosk captures a full-resolution still, detects the faces on it, and calls the presign Lambda with the landmarks and smile ratio.  
5. The presign Lambda validates the data, stores it in DynamoDB, and returns a presigned S3 URL. The kiosk uploads the photo to raw/{photoId}.jpg.  
6. The S3 upload triggers the processing Lambda. It reads the landmarks from DynamoDB, draws hats with Sharp using the same placement math as the live preview, overlays the Nice or Naughty frame, and writes final/{photoId}.jpg.  
7. The Lambda notifies the kiosk over the WebSocket with the image key and the verdict, and the kiosk displays the final photo from CloudFront.

**Technology stack**

| Layer | Technology | Role |
| :---- | :---- | :---- |
| Frontend | Next.js (React) | Camera capture, live hat overlay and smile meter, upload, result and verdict display, admin print page |
| Face analysis | OpenCV.js (WebAssembly) in a Web Worker on the kiosk | Face detection and landmarks on every frame; replaces Bedrock and Rekognition |
| Storage | Amazon S3 | Raw and final photos, frame and hat assets |
| Processing | AWS Lambda (Node.js) with Sharp | Hat and frame compositing only; no detection |
| Realtime | API Gateway WebSocket API | Pushes the result to the kiosk |
| State | Amazon DynamoDB | Maps photo ID to WebSocket connection ID, status and face analysis |
| Delivery | Amazon CloudFront (S3 origin with Origin Access Control) | Serves final images from final/ only |
| Infrastructure | AWS CloudFormation | Automates deployment of the backend |

**Face analysis decision: OpenCV running on the kiosk**

The requirement is real-time feedback, which means the analysis has to happen where the camera is.

| Factor | OpenCV.js on the kiosk (chosen) | OpenCV inside Lambda | Rekognition (dropped) |
| :---- | :---- | :---- | :---- |
| Live feedback while posing | Yes, runs on every frame | No, needs a photo upload per analysis | No, needs a photo upload and an API call per analysis |
| Packaging | OpenCV.js build and model files bundled with the kiosk app | Native or WebAssembly build in a Lambda layer or container image | None |
| Cost | No per-image charge; uses the kiosk's own hardware | Lambda compute per photo | Billed per image analyzed |
| Main risk | Kiosk hardware speed; prebuilt OpenCV.js builds may lack the detector we want | Cold starts and package size | Not applicable |

On-device analysis also keeps faces off the network until the guest presses the button, and what is sent is the photo plus a handful of coordinates.

**What changed from v1**

| Area | v1 | v2 |
| :---- | :---- | :---- |
| Background | Removed with Bedrock and replaced | Not touched; the guest's real background stays |
| Face intelligence | None | OpenCV.js on the kiosk, live |
| Overlay | One frame and background per event | Santa hat on every face, plus a Nice or Naughty frame |
| Processing Lambda | Bedrock call plus Sharp | Sharp only, reads landmarks from DynamoDB |
| Presign Lambda | Returns an upload URL | Also validates and stores the face analysis |
| Result message | done and image key | done, image key and verdict |
| Prerequisites | Bedrock model access in the region | A kiosk browser that runs WebAssembly fast enough (to be tested) |

## **4\. Requirements and Technical Implementation**

### **Components**

| Component | Responsibility |
| :---- | :---- |
| Next.js kiosk app (/) | Camera, live hat overlay and smile meter, 10-second countdown, upload, WebSocket client, result and verdict display |
| Face detection worker (kiosk) | OpenCV.js in a Web Worker; takes video frames, returns faces with landmarks without blocking the UI |
| Admin print page (/print) | Admin-gated list of processed photos with a print button |
| Presign Lambda | Validates the face analysis, stores it in DynamoDB, and issues a short-lived S3 upload URL for raw/{photoId}.jpg |
| S3 bucket | Stores raw/, final/, and assets/ (frames, hat) |
| Processing Lambda (rewritten) | Triggered by S3 ObjectCreated on raw/; draws hats and the frame with Sharp, writes final/, notifies |
| WebSocket API (API Gateway) | Holds kiosk connections; routes \$connect and \$disconnect |
| Connect and disconnect Lambdas | Save and remove the photo ID to connection ID mapping |
| DynamoDB table | photoId (partition key), connectionId, status, analysis, verdict, ttl |
| CloudFront (required) | Serves final photos with caching; bucket stays private through Origin Access Control. Can also serve the OpenCV.js files |
| Stub processor Lambda (dev only, new) | Returns a fake done and random verdict after a short delay so the kiosk and infrastructure can be integrated before the real pipeline exists |

### **Lambda functions**

| Lambda | Status | Notes |
| :---- | :---- | :---- |
| ws-connect | Unchanged | Saves {photoId, connectionId, status: connected, ttl} |
| ws-disconnect | Unchanged | Removes the mapping |
| presign | Changed | Now also accepts the face analysis, validates it, derives the verdict and stores it |
| process-photo | Rewritten | Bedrock removed and no detection; reads the analysis from DynamoDB and composites with Sharp |
| process-photo-stub | New (dev only) | Fake result for early integration and kiosk testing |
| Shared helpers (shared/lib) | New | setStatus for DynamoDB transitions and notifyKiosk for PostToConnection with GoneException ignored |

### **Shared code**

Three small pure-TypeScript modules are written once and used by both the kiosk and the Lambdas, so the live preview and the final image can never disagree:

| Module | Functions | Used by |
| :---- | :---- | :---- |
| shared/scoring | computeSmileRatio(face), aggregateRatio(faces), verdictFor(ratio), plus a config file holding the threshold | Kiosk (live meter), presign Lambda (verdict) |
| shared/hat-math | computeHatTransform(face) returns hat center, width and rotation | Kiosk (canvas preview), processing Lambda (Sharp) |
| shared/contracts.md | Keys, DynamoDB item, message formats, the Face object | Everyone |

The kiosk also has a face detection module with the signature detectFaces(frame: ImageData): Promise\<Face\[\]\>, and the Lambda has a compositor with applyHats(image, faces) and applyFrame(image, verdict, eventId).

Face is a plain object in **pixel coordinates of the image it was detected on**: bounding box, confidence, both eye centers, nose tip and both mouth corners. OpenCV's YuNet detector returns exactly these five landmarks. Left and right always mean left and right as seen in the image.

### **Data model**

* **S3 keys:** raw/{photoId}.jpg, final/{photoId}.jpg, assets/frames/{eventId}/nice.png, assets/frames/{eventId}/naughty.png, assets/hats/santa.png  
* **S3 object metadata on final/:** verdict (nice or naughty), so the print page can show a badge without reading DynamoDB.  
* **Presign request:** { photoId, analysis: { width, height, smileRatio, faces: \[Face\] } }, where width and height are the pixel size of the photo that will be uploaded.  
* **DynamoDB item:** photoId, connectionId, status (connected, processing, done, error), analysis (as sent, validated), verdict (derived by the presign Lambda from smileRatio and the shared threshold), ttl (one hour after connect).  
* **WebSocket messages to the kiosk:**  
  * { "status": "done", "key": "final/{photoId}.jpg", "verdict": "nice" }  
  * { "status": "error", "code": "NO\_FACE", "message": "..." }  
* **Error codes:** NO\_FACE (no face in the analysis), INVALID\_ANALYSIS (missing, malformed or out-of-range data), ASSET\_MISSING (frame or hat file not found), INTERNAL (anything else).  
* **Status writers:** ws-connect writes connected; process-photo writes processing, done and error.  
* **Image sizes (final):** the final image is a 1200 by 3600 portrait JPEG; frames are transparent PNGs of exactly that size; the hat is a tightly cropped transparent PNG whose brim is centered along its bottom edge.

### **Processing Lambda steps**

1. Read the S3 event, derive the photo ID from the key, and set the status to processing.  
2. Read the analysis and verdict from DynamoDB. If they are missing, fail with INVALID\_ANALYSIS.  
3. Read the raw photo from S3 and auto-orient it. If its size differs from analysis.width and height, scale the landmarks to match.  
4. Draw a Santa hat on every face using computeHatTransform and Sharp, in one composite call.  
5. Fit the image to the output size and overlay the frame for the verdict, so the frame sits on top of everything.  
6. Write final/{photoId}.jpg with ContentType: image/jpeg, a CacheControl header and the verdict metadata. The key is derived from the photo ID, so a retried event overwrites rather than duplicates.  
7. Set the status to done, look up the connection ID and send the result with PostToConnection. Ignore GoneException, which means the kiosk disconnected.  
8. On any failure, set the status to error and send an error message with a code so the kiosk never waits forever.

Suggested starting settings: 1 GB memory and a 30-second timeout, then tune from measured timings. Without a detection step this function is much lighter than in v1.

### **Live detection on the kiosk**

* **Detector:** OpenCV's YuNet face detector (FaceDetectorYN) gives the face box plus eyes, nose and mouth corners in one pass. Prebuilt OpenCV.js releases have lacked this class (a 2022 forum thread reports it undefined in 4.6.0), so the first task is to check the current prebuilt build and, if needed, build our own OpenCV.js with it enabled.  
* **Fallback detector:** if the custom build is blocked, use OpenCV's Haar face and smile classifiers, which ship in prebuilt OpenCV.js. They give boxes rather than landmarks, so the smile ratio becomes smile-box width divided by face-box width, with its own threshold. Calibrate it separately.  
* **Worker and speed:** detection runs in a Web Worker on a downscaled copy of each frame so the interface stays smooth. Prefer a single-threaded WebAssembly build unless the app is served with the headers that cross-origin isolation requires. The target is about 10 detections per second on the real kiosk, to be measured.  
* **Live overlay:** each update draws the hat on a canvas over the video using computeHatTransform, and a smile meter that tips between Naughty and Nice. Positions are lightly smoothed to avoid jitter.  
* **Hints:** the screen tells the guest when no face is found, when the face is turned too far, or when it is too small or too far away.  
* **Capture:** the full-resolution still is captured at the end of the countdown and detected once more, so the hat in the final image uses landmarks from the same pixels it is drawn on.  
* **Offline:** the OpenCV.js file and the model ship with the app and are cached, so a weak venue network does not stop the live preview.

### **Smile scoring specification**

The verdict depends only on how wide the smile is.

* **Ratio:** smileRatio \= distance(mouthLeft, mouthRight) / distance(leftEye, rightEye), in pixels. Dividing by the eye distance makes the score independent of how close the guest stands.  
* **Smoothing:** the detector's five landmarks are coarser than a dense landmark model, so the live ratio is the median over about the last second of frames. The same smoothed value is sent with the photo.  
* **Verdict:** nice if the ratio is at or above a threshold, otherwise naughty. The threshold lives in a shared config file used by the kiosk and the presign Lambda, so it can change without code edits and both always agree.  
* **Head pose:** the detector reports no pose. Roll comes from the angle of the eye line. A turned face makes the mouth look narrower, so the offset of the nose from the eye midpoint, divided by the eye distance, flags turned faces; the ratio is then not used and the guest is asked to face the camera.  
* **Several faces:** every face gets a hat. The verdict comes from the mean ratio across usable faces, so a group gets one frame.  
* **Calibration:** the threshold is chosen by recording the ratio for clear smiles, closed-mouth smiles and neutral faces on the sample photo set. No number is fixed in this document on purpose. If neutral faces with wide mouths come out as Nice, add a second opinion, for example OpenCV's Haar smile classifier, which is known to be noisy.

### **Santa hat placement specification**

One function, computeHatTransform(face), returns the hat's brim center, width and rotation. The kiosk preview and the Lambda both call it.

* **Rotation:** the angle of the line between the eyes.  
* **Size:** hat width is a multiple of the eye distance. Start around 2.5 to 3 times and adjust visually.  
* **Position:** the brim center sits above the midpoint of the eyes, moved along the face's own up direction (perpendicular to the eye line) by roughly one eye distance. These are starting values to tune on the sample set.  
* **Turned heads:** shift the hat slightly sideways in the direction of the nose offset so it stays on the head.  
* **Edges:** if the hat would extend past the image edge, clip it before compositing instead of letting the composite step fail.  
* **Order:** hats first, then the frame, so the frame always stays on top.  
* All constants live in one config file so they can be tuned together.

### **Privacy and fairness**

* Detection runs on the kiosk. Only the photo and a handful of landmark coordinates are uploaded, and no AWS AI service is involved.  
* The pipeline detects faces; it never tries to identify anyone.  
* The kiosk shows a short notice before capture and labels the result as for fun, based only on smile width.  
* raw/ objects expire automatically after a short retention period set by the team, and DynamoDB items expire through the TTL.  
* Smile width differs between people, so the retake button is always available and the result screen never describes the verdict as a judgment of the person.

## **5\. Team and Ownership**

The work is split across seven people. Each person works inside their own folder; changes to shared/contracts.md need the whole team's agreement.

| Member | Area | Folder |
| :---- | :---- | :---- |
| (TBD) | Kiosk app flow: camera, countdown, upload, result, reconnect, live smile meter and hints | apps/kiosk |
| (TBD) | Admin print page, creative assets, sample photo set, threshold calibration | apps/kiosk/app/print, assets/ |
| (TBD) | Realtime and state backend, presign with analysis, shared helpers, stub, end-to-end test | services/ws-\*, services/presign, shared/lib |
| (TBD) | Processing Lambda and the shared smile scoring module | services/process-photo, shared/scoring |
| (TBD) | Face detection with OpenCV.js: build, worker, live speed | apps/kiosk/lib/vision |
| (TBD) | Hat math, live overlay, Sharp compositing | shared/hat-math, apps/kiosk/lib/overlay, services/process-photo/src/compose |
| Ryan | Infrastructure (CloudFormation) | infra |

## **6\. Risks and Open Decisions**

**Known risks**

* The OpenCV.js detector is the riskiest piece. Prebuilt builds may lack YuNet, and a custom build takes time. Do this spike first; the Haar fallback keeps the project moving.  
* Kiosk hardware may be too slow for smooth live detection. Test on the real device early and lower the detection resolution or rate if needed.  
* Five landmarks are noisy, so the smile threshold may not feel fair until it is smoothed and calibrated on real faces.  
* The preview and the final image must match. Both use the shared hat and scoring modules; add a test that feeds the same face to both.  
* The Lambda trusts landmarks sent by the kiosk. The presign Lambda validates ranges and counts, which is enough for a controlled kiosk.  
* OpenCV.js is a large download. Bundle it with the app and cache it.  
* Hats can land wrongly on tall hair, tilted heads, faces near the top edge, and very small faces in groups. Test with a varied sample set.  
* Sharp must be built for the Lambda runtime (Linux, matching the chosen CPU architecture).  
* The S3 trigger must be filtered to raw/ so writing to final/ does not retrigger the Lambda.  
* CloudFront must only be allowed to read final/\*. Do not expose raw/ or assets/.  
* A retried event overwrites final/{photoId}.jpg at the same key, so CloudFront could serve a cached older copy. Invalidate the path or lower the TTL if it happens.

