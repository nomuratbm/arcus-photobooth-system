// Detector calibration harness for prompt 07 (smile-threshold calibration).
//
// NOT a `node --test` suite (does not match tests/**/*.test.mjs). Runs the REAL
// production code chain headless on Node 24 against the sample photos in
// assets/test/sample-set-1:
//   1. apps/kiosk/public/vision/opencv-5.1.0.js (YuNet WASM build) +
//      face_detection_yunet_2023mar.onnx — the exact bundled assets, with the
//      same detector parameters as public/vision/loader.js still-image path
//      (maxEdge 640, confidence 0.85, NMS 0.3, topK 5000).
//   2. apps/kiosk/lib/vision/detect-faces.ts createFaceDetector — its real
//      decodeFaces/scaleFace path is exercised through a scripted mock worker,
//      so manifest coordinates are what the kiosk would produce for the frame.
//   3. shared/scoring computeSmileRatio / checkTurnedFace / verdictFor — the
//      same modules the presign validator runs.
//
// Usage:
//   node apps/kiosk/tests/calibration-smile.mjs [--filter <substring>] [--out <path>]
//
// Writes a structured manifest (per image: face count, landmarks, ratios;
// per session: three-capture mean) for review + reproduction.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { register, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

// Enable extensionless / directory .ts imports for the real kiosk modules, and
// map shared/scoring's `./foo.js` specifiers onto the `foo.ts` sources.
register('./ts-resolve.mjs', import.meta.url);
register('./calibration-resolve.mjs', import.meta.url);

// Stub the only browser global detect-faces.ts touches at runtime.
globalThis.ImageBitmap = class ImageBitmap {};

const here = path.dirname(fileURLToPath(import.meta.url));
const kioskRoot = path.resolve(here, '..');
const repoRoot = path.resolve(kioskRoot, '../..');
const samplesDir = path.join(repoRoot, 'assets/test/sample-set-1');

const argv = process.argv.slice(2);
const argValue = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const filter = argValue('--filter');
const outPath = argValue('--out') ?? path.join(repoRoot, 'docs/pr-evidence/smile-calibration/results.json');

// --- Production detector parameters (must mirror public/vision/loader.js) ---
const DETECTION_MAX_EDGE = 640; // still-image path
const CONFIDENCE_THRESHOLD = 0.85;
const NMS_THRESHOLD = 0.3;
const TOP_K = 5000;

const { createFaceDetector } = await import('../lib/vision/detect-faces.ts');
const { computeSmileRatio, checkTurnedFace, verdictFor, SCORING_CONFIG } =
  await import('../../../shared/scoring/index.ts');

// --- Load the real OpenCV WASM build in Node (UMD CommonJS branch) ---
const require = createRequire(import.meta.url);
const cv = require(path.join(kioskRoot, 'public/vision/opencv-5.1.0.js'));
if (!cv.Mat) {
  await new Promise((resolve, reject) => {
    cv.onRuntimeInitialized = resolve;
    cv.onAbort = () => reject(new Error('OpenCV WASM runtime aborted'));
  });
}
const modelPath = path.join(kioskRoot, 'public/vision/face_detection_yunet_2023mar.onnx');
cv.FS_createDataFile('/', 'face_detection_yunet_2023mar.onnx',
  new Uint8Array(readFileSync(modelPath)), true, false, false);
const detector = new cv.FaceDetectorYN(
  '/face_detection_yunet_2023mar.onnx', '', new cv.Size(320, 320),
  CONFIDENCE_THRESHOLD, NMS_THRESHOLD, TOP_K,
);

// --- YuNet rows -> Face[] via the REAL detect-faces.ts decode/scale path ---
class ScriptedWorker {
  constructor() { this.listeners = []; this.lastId = null; }
  addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((f) => f !== fn); }
  postMessage(msg) { this.lastId = msg.id; }
  terminate() {}
  emit(data) { for (const fn of [...this.listeners]) fn({ data }); }
}
const worker = new ScriptedWorker();
const faceDetector = createFaceDetector(worker);

function decodeFacesFor(fullFrame, rows, scaledWidth, scaledHeight) {
  const promise = faceDetector.detectFaces(fullFrame);
  worker.emit({
    kind: 'faces', id: worker.lastId, rows, width: scaledWidth, height: scaledHeight,
  });
  return promise;
}

// --- Detect on one decoded RGBA image, exactly like loader.js detect() ---
function detectRGBA(data, width, height) {
  const scale = Math.min(1, DETECTION_MAX_EDGE / Math.max(width, height));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  const size = new cv.Size(scaledWidth, scaledHeight);
  const mats = [];
  try {
    const rgba = cv.matFromImageData({ data, width, height });
    mats.push(rgba);
    let input = rgba;
    if (scaledWidth !== width || scaledHeight !== height) {
      input = new cv.Mat();
      mats.push(input);
      cv.resize(rgba, input, size, 0, 0, cv.INTER_AREA);
    }
    const bgr = new cv.Mat();
    mats.push(bgr);
    cv.cvtColor(input, bgr, cv.COLOR_RGBA2BGR);
    const faces = new cv.Mat();
    mats.push(faces);
    detector.setInputSize(size);
    detector.detect(bgr, faces);
    const rows = faces.rows === 0 ? new Float32Array() : faces.data32F.slice();
    return { rows, scaledWidth, scaledHeight };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

const round = (v) => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v);

function measureFace(face) {
  const smileRatio = computeSmileRatio(face);
  const turned = checkTurnedFace(face);
  return {
    confidence: round(face.confidence),
    box: {
      x: round(face.box.x), y: round(face.box.y),
      width: round(face.box.width), height: round(face.box.height),
    },
    landmarks: {
      leftEye: { x: round(face.leftEye.x), y: round(face.leftEye.y) },
      rightEye: { x: round(face.rightEye.x), y: round(face.rightEye.y) },
      nose: { x: round(face.nose.x), y: round(face.nose.y) },
      mouthLeft: { x: round(face.mouthLeft.x), y: round(face.mouthLeft.y) },
      mouthRight: { x: round(face.mouthRight.x), y: round(face.mouthRight.y) },
    },
    smileRatio: round(smileRatio),
    turnedFaceRatio: round(turned.turnedFaceRatio),
    usableForScoring: turned.isUsable && smileRatio !== null,
    verdictAtConfiguredThreshold: verdictFor(smileRatio === null ? null : smileRatio),
  };
}

// --- Main loop over the sample set ---
const files = readdirSync(samplesDir)
  .filter((f) => /\.jpg$/i.test(f))
  .filter((f) => (filter ? f.includes(filter) : true))
  .sort();

const images = [];
const sessions = new Map();

for (const file of files) {
  const filePath = path.join(samplesDir, file);
  const { data, info } = await sharp(filePath).ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  const { rows, scaledWidth, scaledHeight } = detectRGBA(
    new Uint8ClampedArray(data), width, height,
  );
  const faces = await decodeFacesFor({ width, height }, rows, scaledWidth, scaledHeight);
  const measurements = faces.map(measureFace);

  images.push({
    file,
    width,
    height,
    detInput: { width: scaledWidth, height: scaledHeight },
    faceCount: measurements.length,
    faces: measurements,
  });

  // Group into guest sessions: "<uuid>-<captureIndex>.jpg".
  const m = /^(.+)-(\d+)\.jpg$/i.exec(file);
  if (m) {
    const session = sessions.get(m[1]) ?? { captures: [] };
    session.captures.push({ file, captureIndex: Number(m[2]), measurements });
    sessions.set(m[1], session);
  }

  const ratios = measurements.map((f) => f.smileRatio).filter((r) => r !== null);
  console.log(`${file}: ${measurements.length} face(s) ratios=[${ratios.join(', ')}]`);
}

// Session-level means (final verdict = mean of the three capture ratios).
const sessionResults = [...sessions.entries()].map(([id, session]) => {
  const captures = session.captures
    .sort((a, b) => a.captureIndex - b.captureIndex)
    .map((c) => {
      const usable = c.measurements.filter((f) => f.usableForScoring && f.smileRatio !== null);
      const mean = usable.length === 0
        ? null
        : usable.reduce((s, f) => s + f.smileRatio, 0) / usable.length;
      return { file: c.file, captureIndex: c.captureIndex, ratio: round(mean) };
    });
  const ratios = captures.map((c) => c.ratio).filter((r) => r !== null);
  const sessionMean = ratios.length === captures.length && ratios.length > 0
    ? round(ratios.reduce((s, r) => s + r, 0) / ratios.length)
    : null;
  return {
    sessionId: id,
    captureCount: captures.length,
    captures,
    sessionMeanRatio: sessionMean,
    verdictAtConfiguredThreshold: sessionMean === null ? null : verdictFor(sessionMean),
  };
});

const allRatios = images.flatMap((img) => img.faces)
  .filter((f) => f.smileRatio !== null).map((f) => f.smileRatio).sort((a, b) => a - b);
const sorted = (arr) => [...arr].sort((a, b) => a - b);
const quantile = (arr, q) => {
  if (arr.length === 0) return null;
  const i = (arr.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return round(arr[lo] + (arr[hi] - arr[lo]) * (i - lo));
};
const sessionMeans = sorted(sessionResults.map((s) => s.sessionMeanRatio).filter((r) => r !== null));

const manifest = {
  generatedAt: new Date().toISOString(),
  prompt: '07 — detector calibration (smile threshold)',
  codePaths: {
    detectorAssets: 'apps/kiosk/public/vision (opencv-5.1.0.js + face_detection_yunet_2023mar.onnx)',
    decode: 'apps/kiosk/lib/vision/detect-faces.ts createFaceDetector',
    scoring: 'shared/scoring computeSmileRatio / checkTurnedFace / verdictFor',
    workerParameters: 'public/vision/loader.js still-image path',
  },
  detectorParams: {
    detectionMaxEdge: DETECTION_MAX_EDGE,
    confidenceThreshold: CONFIDENCE_THRESHOLD,
    nmsThreshold: NMS_THRESHOLD,
    topK: TOP_K,
  },
  configuredSmileThreshold: SCORING_CONFIG.smileThreshold,
  sampleSet: { dir: 'assets/test/sample-set-1', files: files.length, images: images.length },
  summary: {
    facesDetected: allRatios.length,
    imagesWithNoFace: images.filter((i) => i.faceCount === 0).map((i) => i.file),
    perFaceRatio: {
      min: quantile(allRatios, 0), p25: quantile(allRatios, 0.25),
      median: quantile(allRatios, 0.5), p75: quantile(allRatios, 0.75),
      p90: quantile(allRatios, 0.9), max: quantile(allRatios, 1),
    },
    sessionMeanRatio: {
      min: quantile(sessionMeans, 0), p25: quantile(sessionMeans, 0.25),
      median: quantile(sessionMeans, 0.5), p75: quantile(sessionMeans, 0.75),
      p90: quantile(sessionMeans, 0.9), max: quantile(sessionMeans, 1),
    },
    sortedPerFaceRatios: allRatios,
  },
  images,
  sessions: sessionResults,
};

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`\nManifest written: ${outPath}`);
console.log(`Faces: ${allRatios.length} | per-face ratio quartiles:`,
  JSON.stringify(manifest.summary.perFaceRatio));
console.log(`Session means:`, JSON.stringify(manifest.summary.sessionMeanRatio));
