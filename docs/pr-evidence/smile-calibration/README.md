# Smile-threshold calibration — prompt 07 detector acceptance

Calibrated 2026-12-07 against `assets/test/sample-set-1` (real guest photos,
15 sessions — 14 with 3 captures, `ae0c3835…` with 2 — plus 2 duplicate
`… (1).jpg` copies). This closes the
"calibrate `shared/scoring/config.ts` … record measured thresholds and
remaining failures" item of prompt 07 in
`.qoder/plans/Infrastructure_Adoption_Implementation_Prompts_38abe75a.md`.
Repository-local exercise only — no AWS resource was touched.

## Result

**`SCORING_CONFIG.smileThreshold` was calibrated from the `0.72` placeholder to
`0.80`** in `shared/scoring/config.ts` (propagated to the kiosk copy via
`npm --prefix shared/hat-math run sync:kiosk`, rebuilt into
`shared/scoring/dist`, and recorded in `shared/contracts.md`).

0.80 is the recall-favoring operating point chosen from the measured sweep:
photobooth UX treats a false `naughty` (guest smiling but scored Naughty) as
the worse error. No threshold separates the classes cleanly — see
"Remaining failures" below; this is a metric limitation, not a tuning miss.

## How to reproduce

```sh
node apps/kiosk/tests/calibration-smile.mjs
```

Runs the real production chain headless on Node 24 over every
`assets/test/sample-set-1/*.jpg` and rewrites `results.json`:

- Detector: the bundled `apps/kiosk/public/vision/opencv-5.1.0.js` (UMD
  CommonJS branch) + `face_detection_yunet_2023mar.onnx`, with the exact
  `loader.js` still-image parameters (maxEdge 640, confidence 0.85, NMS 0.3,
  topK 5000). JPEGs are decoded to RGBA with the kiosk's existing `sharp`.
- Landmarks: decoded and rescaled through the real
  `apps/kiosk/lib/vision/detect-faces.ts` `createFaceDetector` path (scripted
  mock worker, same 15-float YuNet rows the browser worker posts).
- Scoring: `computeSmileRatio` / `checkTurnedFace` / `verdictFor` from
  `shared/scoring` source.

## Measurements

47 files → 109 faces at detector confidence ≥ 0.85 (2 files with 0 faces, both
full clown-mask captures; the mask itself was detected once at 0.8536). The
`… (1).jpg` duplicates were measured too (4 faces) and are flagged in
`results.json`; exclude them when counting distinct guests.

Per-face `mouthWidth / eyeDistance` (all 109 faces produced a non-null ratio):

| statistic | min | p25 | median | p75 | p90 | max |
|---|---|---|---|---|---|---|
| per-face ratio | 0.7391 | 0.8264 | 0.8504 | 0.8705 | 0.8888 | 0.9357 |
| session mean (3 captures) | 0.8279 | 0.8390 | 0.8457 | 0.8559 | 0.8668 | 0.9280 |

Pose gating (`checkTurnedFace` at its 0.75 placeholder) excluded 5 clearly
turned faces from aggregation; the profile shot at 0.7391 (turnedFaceRatio
1.2492) is one of them.

## Labels and threshold sweep

All 109 faces were visually reviewed from ratio-sorted contact-sheet crops
(labels in `labeled-faces.json`, one entry per face with file, ratio and
review label; review performed 2026-12-07 by the coding agent — a human
re-check of the labels is advisable before production sign-off):

| label | meaning | n | ratio range | median |
|---|---|---|---|---|
| S | clear/open smile | 19 | 0.8352–0.9357 | 0.8649 |
| C | closed-mouth smile | 42 | 0.7800–0.8889 | 0.8437 |
| N | neutral / non-smile (pouts, surprise, tongue-out, serious) | 47 | 0.7391–0.9010 | 0.8482 |
| X | prop mask face (excluded) | 1 | 0.8536 | — |

Sweep (face-level, `nice` = ratio ≥ t, X excluded):

| t | smiles correct | neutrals correct | accuracy |
|---|---|---|---|
| 0.72 (old placeholder) | 61/61 | 0/47 | 0.565 |
| 0.78 | 61/61 | 4/47 | 0.602 |
| **0.80 (calibrated)** | **60/61** | **11/47** | **0.657** |
| 0.82 | 51/61 | 17/47 | 0.630 |
| 0.84 | 44/61 | 22/47 | 0.611 |
| 0.86 | 25/61 | 33/47 | 0.537 |
| 0.90 | 5/61 | 45/47 | 0.463 |

The old 0.72 placeholder scored every face in the set `nice` (minimum measured
ratio 0.7391) — i.e. it rejected nothing.

## Remaining failures (recorded per prompt 07)

- **False positives (neutral → Nice):** 36 of 47 labeled neutral faces still
  cross 0.80. Duck-face pouts and surprise "O" mouths pull the mouth corners
  apart, landing them among the smiles (e.g. `915dd35d…-2.jpg` at 0.8335 is a
  fully neutral face; `b225f25f…-2.jpg` at 0.791 is a cat-filter pout).
- **False negatives (smile → Naughty):** at 0.80 only one labeled smile falls
  below (a 0.78 closed-mouth smile, itself pose-excluded in production).
  Closed-mouth smiles cluster at 0.78–0.84, overlapping the entire neutral
  band, so raising the threshold to cut false positives destroys recall
  (t=0.86 loses 36 of 61 smiles).
- **Session level:** every session with a usable face has a three-capture mean
  ≥ 0.8279, so the equal-mean verdict currently cannot reject any neutral
  session in this set.
- **Detector notes (assumptions hold):** YuNet row decoding, coordinate
  rescaling and landmark ordering behaved correctly on all 47 images; no false
  landmark geometry was observed. One prop mask was detected as a face
  (conf 0.85) while the same mask missed the 0.85 gate in two other captures;
  masks/props are an accepted detector edge case, not a scoring bug.
- **Conclusion:** the mouth-spread ratio confirms the contract's assumption
  that it is a *mouth-width* measure, not a smile classifier. Calibrating to
  0.80 makes the operating point explicit; reliable neutral rejection needs an
  added mouth-curvature/lip-raise feature or a real smile classifier — a
  contract amendment requiring team sign-off, out of scope here.
- `DEFAULT_TURNED_FACE_THRESHOLD` (0.75) and the hat constants were NOT
  recalibrated in this pass; the 5 pose-exclusions above suggest 0.75 behaves
  plausibly, but they remain placeholders.

## Files

- `results.json` — machine-readable manifest: per image (filename, dimensions,
  detector input size, face count, per-face box/landmarks/confidence/
  smileRatio/turnedFaceRatio/verdict) and per session (capture ratios, mean).
- `labeled-faces.json` — the per-face review labels in ratio-sorted order plus
  the sweep table and session rollup used above.
