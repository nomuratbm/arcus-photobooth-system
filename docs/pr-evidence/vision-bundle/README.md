# Bundle OpenCV.js and YuNet

## Summary

The kiosk serves OpenCV.js 5.1.0 and the YuNet ONNX model from its own origin. On `/camera`, a worker reports download progress, initializes YuNet, and reuses the versioned assets from the browser cache.

## Evidence

| Screenshot | What it shows |
| --- | --- |
| `01-first-load-progress.png` | The camera preview remains visible while the status reports “Downloading face detection… 5%.” |
| `02-preview-ready.png` | The normal camera view after loading, with the progress message cleared. |
| `03-firefox-cache-hit.png` | Firefox DevTools shows `cached` in the Transferred column for both the OpenCV.js file and the YuNet model. |

The screenshots were shown in chat. The filenames above are the intended names for attaching the originals to the PR.

## Merge risk

Reverting the PR removes asset loading and the loading status. The first uncached visit downloads about 16 MB. The change affects kiosk camera startup.

## Stack

Base the bundling PR on `xmas` and the next detector PR on the bundling branch. Each subsequent PR can target the branch for its immediate dependency.
