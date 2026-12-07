# Smile-threshold calibration — FER-MobileFaceNet-INT8

Calibrated against `assets/test/sample-set-1` (real guest photos, 15 sessions —
14 with 3 captures, `ae0c3835…` with 2 — plus 2 duplicate `… (1).jpg` copies)
using the bundled YuNet detector and OpenCV Zoo
`facial_expression_recognition_mobilefacenet_2022july_int8.onnx` (`P(happy)` in
`[0, 1]`). Repository-local exercise only — no AWS resource was touched.

## Result

**`SCORING_CONFIG.smileThreshold` is calibrated to `0.50`** in
`shared/scoring/config.ts` (propagated to the kiosk copy via
`npm --prefix shared/hat-math run sync:kiosk`, rebuilt into
`shared/scoring/dist`, and recorded in `shared/contracts.md`).

Replacing the 5-point `mouthWidth / eyeDistance` heuristic (which could not
separate pouts or open-mouth non-smiles from smiles, and could not reject any
neutral session) with FER-MobileFaceNet-INT8 raises face-level accuracy from
`0.657` (at `0.80`) to **`0.843`** (at `0.50`, ROC AUC **`0.8959`**) and cleanly
separates smiling sessions (`0.5202`–`1.0000`, `nice`) from non-smiling sessions
(`0.3335`–`0.3605`, `naughty`).

## How to reproduce

```sh
node apps/kiosk/tests/calibration-smile.mjs
```

Runs the real production chain headless on Node over every
`assets/test/sample-set-1/*.jpg` and rewrites `results.json`:

- Detector & FER: the bundled `apps/kiosk/public/vision/opencv-5.1.0.js` (UMD
  CommonJS branch), `face_detection_yunet_2023mar.onnx`, and
  `facial_expression_recognition_mobilefacenet_2022july_int8.onnx`, with the
  exact `loader.js` still-image parameters (`mode: "still"`, maxEdge 640,
  confidence 0.85, NMS 0.3, topK 5000, 112×112 5-point similarity-aligned RGB
  crop normalized via `(rgb - 127.5) / 127.5`, softmax index 3 = `happy`).
  JPEGs are decoded to RGBA with the kiosk's existing `sharp`.
- Landmarks & scores: decoded and rescaled through the real
  `apps/kiosk/lib/vision/detect-faces.ts` `createFaceDetector` path (scripted
  mock worker, same 15-float YuNet rows + `smileScores` `Float32Array` the
  browser worker posts).
- Scoring: `computeSmileRatio` / `checkTurnedFace` / `verdictFor` from
  `shared/scoring` source.

## Measurements

47 files → 109 faces at detector confidence ≥ 0.85 (2 files with 0 faces, both
full clown-mask captures; the mask itself was detected once at 0.8536). The
`… (1).jpg` duplicates were measured too (4 faces) and are included in
`results.json`.

Per-face `P(happy)` (all 109 faces produced a finite score in `[0, 1]`):

| statistic | min | p25 | median | p75 | p90 | max |
|---|---|---|---|---|---|---|
| per-face `P(happy)` | 0.0000 | 0.0755 | 0.8869 | 0.9995 | 1.0000 | 1.0000 |
| session mean (3 captures) | 0.3335 | 0.5237 | 0.6842 | 0.7708 | 0.9654 | 1.0000 |

Pose gating (`checkTurnedFace` at its 0.75 placeholder) excluded 5 clearly
turned faces from aggregation.

## Labels and threshold sweep

Evaluated against the 109 visually reviewed face labels in `labeled-faces.json`
(108 non-prop faces: 61 smiles `S`+`C`, 47 neutral/non-smiles `N`; 1 prop mask
`X` excluded):

| label | meaning | n | `P(happy)` range | median |
|---|---|---|---|---|
| S | clear/open smile | 19 | 0.0737–1.0000 | 0.9999 |
| C | closed-mouth smile | 42 | 0.0000–1.0000 | 0.9971 |
| N | neutral / non-smile (pouts, surprise, tongue-out, serious) | 47 | 0.0000–0.9988 | 0.0589 |
| X | prop mask face (excluded) | 1 | 0.8869 | — |

ROC AUC: **`0.8959`** (all 108 labeled faces) / **`0.8933`** (103 pose-usable
labeled faces).

Sweep (face-level, `nice` = `P(happy)` ≥ t, `X` excluded):

| t | smiles correct | neutrals correct | accuracy |
|---|---|---|---|
| 0.20 | 59/61 | 30/47 | 0.824 |
| 0.30 | 59/61 | 31/47 | 0.833 |
| 0.40 | 57/61 | 32/47 | 0.824 |
| **0.50 (calibrated)** | **57/61** | **34/47** | **0.843** |
| 0.60 | 54/61 | 35/47 | 0.824 |
| 0.70 | 52/61 | 35/47 | 0.806 |
| 0.80 | 47/61 | 35/47 | 0.759 |
| 0.90 | 44/61 | 39/47 | 0.769 |

## Session-level separation (threshold 0.50)

| session | captures | mean `P(happy)` | verdict |
|---|---|---|---|
| `a80e8a0a` | 3 | 0.3335 | `naughty` |
| `915dd35d` | 3 | 0.3346 | `naughty` |
| `1a75e9f0` | 3 | 0.3605 | `naughty` |
| `b225f25f` | 3 | 0.5202 | `nice` |
| `8b118731` | 3 | 0.5341 | `nice` |
| `4aee4a4c` | 3 | 0.6340 | `nice` |
| `649c534e` | 3 | 0.6642 | `nice` |
| `430683d5` | 3 | 0.7042 | `nice` |
| `459da46d` | 3 | 0.7384 | `nice` |
| `89d3b047` | 3 | 0.7588 | `nice` |
| `93a96c0b` | 3 | 0.7748 | `nice` |
| `20eb4854` | 3 | 0.8994 | `nice` |
| `ae0c3835` | 2 | 0.9937 | `nice` |
| `333aa72c` | 3 | 1.0000 | `nice` |
| `a7180b67` | 3 (prop mask; 2 with 0 faces) | `null` | `null` |

## Remaining notes

- `DEFAULT_TURNED_FACE_THRESHOLD` (0.75) and the hat constants were not
  recalibrated in this pass.
- One prop mask (`a7180b67…-2.jpg`) still passes YuNet at 0.85 confidence while
  missing the gate on the other two captures; masks/props remain an accepted
  detector edge case.

## Files

- `results.json` — machine-readable manifest: per image (filename, dimensions,
  detector input size, face count, per-face box/landmarks/confidence/
  smileRatio/turnedFaceRatio/verdict) and per session (capture ratios, mean).
- `labeled-faces.json` — the per-face review labels from the initial visual
  review.
