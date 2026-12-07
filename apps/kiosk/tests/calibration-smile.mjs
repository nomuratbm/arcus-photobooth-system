// Detector calibration harness for prompt 07 (smile-threshold calibration).
//
// NOT a `node --test` suite (does not match tests/**/*.test.mjs). Runs the REAL
// production code chain headless on Node 24 against the sample photos in
// assets/test/sample-set-1:
//   1. apps/kiosk/public/vision/opencv-5.1.0.js (YuNet + FER WASM build),
//      face_detection_yunet_2023mar.onnx, and
//      facial_expression_recognition_mobilefacenet_2022july_int8.onnx — the
//      exact bundled assets, with the same detector + FER parameters as
//      public/vision/loader.js still-image path (maxEdge 640, confidence 0.85,
//      NMS 0.3, topK 5000, 112x112 similarity-aligned RGB FER input).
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

// --- Production detector & FER parameters (must mirror public/vision/loader.js) ---
const DETECTION_MAX_EDGE = 640; // still-image path
const CONFIDENCE_THRESHOLD = 0.85;
const NMS_THRESHOLD = 0.3;
const TOP_K = 5000;
const VALUES_PER_FACE = 15;
const FER_INPUT_SIZE = 112;
const FER_HAPPY_INDEX = 3;
const FER_CLASS_COUNT = 7;
const FER_REF_POINTS = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

function estimateSimilarityTransform(srcPoints) {
  let srcMeanX = 0;
  let srcMeanY = 0;
  let dstMeanX = 0;
  let dstMeanY = 0;
  for (let i = 0; i < 5; i++) {
    srcMeanX += srcPoints[i][0];
    srcMeanY += srcPoints[i][1];
    dstMeanX += FER_REF_POINTS[i][0];
    dstMeanY += FER_REF_POINTS[i][1];
  }
  srcMeanX /= 5;
  srcMeanY /= 5;
  dstMeanX /= 5;
  dstMeanY /= 5;

  let denom = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < 5; i++) {
    const sx = srcPoints[i][0] - srcMeanX;
    const sy = srcPoints[i][1] - srcMeanY;
    const dx = FER_REF_POINTS[i][0] - dstMeanX;
    const dy = FER_REF_POINTS[i][1] - dstMeanY;
    denom += sx * sx + sy * sy;
    numA += sx * dx + sy * dy;
    numB += sx * dy - sy * dx;
  }
  if (!(denom > 0) || !Number.isFinite(denom)) return null;

  const a = numA / denom;
  const b = numB / denom;
  const tx = dstMeanX - (a * srcMeanX - b * srcMeanY);
  const ty = dstMeanY - (b * srcMeanX + a * srcMeanY);
  return [a, -b, tx, b, a, ty];
}

function softmaxHappy(logits) {
  if (logits.length < FER_CLASS_COUNT) return Number.NaN;
  let maxLogit = -Infinity;
  for (let i = 0; i < FER_CLASS_COUNT; i++) {
    if (logits[i] > maxLogit) maxLogit = logits[i];
  }
  let sumExp = 0;
  let happyExp = 0;
  for (let i = 0; i < FER_CLASS_COUNT; i++) {
    const e = Math.exp(logits[i] - maxLogit);
    sumExp += e;
    if (i === FER_HAPPY_INDEX) happyExp = e;
  }
  return sumExp > 0 ? happyExp / sumExp : Number.NaN;
}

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

const ferModelName = 'facial_expression_recognition_mobilefacenet_2022july_int8.onnx';
const ferModelPath = path.join(kioskRoot, 'public/vision', ferModelName);
cv.FS_createDataFile('/', ferModelName,
  new Uint8Array(readFileSync(ferModelPath)), true, false, false);
const ferNet = cv.readNetFromONNX(`/${ferModelName}`);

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

function decodeFacesFor(fullFrame, rows, scaledWidth, scaledHeight, smileScores) {
  const promise = faceDetector.detectFaces(fullFrame, { mode: 'still', includeSmile: true });
  worker.emit({
    kind: 'faces', id: worker.lastId, rows, smileScores, width: scaledWidth, height: scaledHeight,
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

    let smileScores;
    if (faces.rows > 0) {
      const rgb = new cv.Mat();
      mats.push(rgb);
      cv.cvtColor(input, rgb, cv.COLOR_RGBA2RGB);

      const ferSize = new cv.Size(FER_INPUT_SIZE, FER_INPUT_SIZE);
      const meanScalar = new cv.Scalar(127.5, 127.5, 127.5);
      const borderScalar = new cv.Scalar(0, 0, 0);
      smileScores = new Float32Array(faces.rows);

      for (let i = 0; i < faces.rows; i++) {
        const offset = i * VALUES_PER_FACE;
        const srcPoints = [
          [rows[offset + 4], rows[offset + 5]],
          [rows[offset + 6], rows[offset + 7]],
          [rows[offset + 8], rows[offset + 9]],
          [rows[offset + 10], rows[offset + 11]],
          [rows[offset + 12], rows[offset + 13]],
        ];
        const coeffs = estimateSimilarityTransform(srcPoints);
        if (!coeffs) {
          smileScores[i] = Number.NaN;
          continue;
        }
        const transformMat = cv.matFromArray(2, 3, cv.CV_64F, coeffs);
        mats.push(transformMat);
        const aligned = new cv.Mat();
        mats.push(aligned);
        cv.warpAffine(
          rgb,
          aligned,
          transformMat,
          ferSize,
          cv.INTER_LINEAR,
          cv.BORDER_CONSTANT,
          borderScalar,
        );
        const blob = cv.blobFromImage(aligned, 1 / 127.5, ferSize, meanScalar, false, false);
        mats.push(blob);
        ferNet.setInput(blob);
        const out = ferNet.forward();
        mats.push(out);
        smileScores[i] = softmaxHappy(out.data32F);
      }
    }

    return { rows, smileScores, scaledWidth, scaledHeight };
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

  const { rows, smileScores, scaledWidth, scaledHeight } = detectRGBA(
    new Uint8ClampedArray(data), width, height,
  );
  const faces = await decodeFacesFor({ width, height }, rows, scaledWidth, scaledHeight, smileScores);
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
    detectorAssets: 'apps/kiosk/public/vision (opencv-5.1.0.js + face_detection_yunet_2023mar.onnx + facial_expression_recognition_mobilefacenet_2022july_int8.onnx)',
    decode: 'apps/kiosk/lib/vision/detect-faces.ts createFaceDetector',
    scoring: 'shared/scoring computeSmileRatio / checkTurnedFace / verdictFor',
    workerParameters: 'public/vision/loader.js still-image path (mode="still", includeSmile=true)',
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
