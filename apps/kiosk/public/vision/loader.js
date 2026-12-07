const assets = [
  { name: "opencv-5.1.0.js", bytes: 15855937 },
  { name: "face_detection_yunet_2023mar.onnx", bytes: 232589 },
  { name: "facial_expression_recognition_mobilefacenet_2022july_int8.onnx", bytes: 1364007 },
];
const detectionMaxEdge = 640;
const benchmarkEdge = Number(new URL(self.location.href).searchParams.get("edge"));
const liveDetectionMaxEdge = [256, 320, 384].includes(benchmarkEdge) ? benchmarkEdge : 320;
const confidenceThreshold = 0.85;
const nmsThreshold = 0.3;
const valuesPerFace = 15;
const ferInputSize = 112;
const ferHappyIndex = 3;
const ferClassCount = 7;
// Official OpenCV Zoo MobileFaceNet 5-point reference landmarks in 112x112 space
// (leftEye, rightEye, nose, mouthLeft, mouthRight as seen in image).
const ferRefPoints = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
let bitmapContext;

// Closed-form 2D non-reflective similarity transform (Umeyama) mapping 5 source
// landmarks onto ferRefPoints. Returns [a, -b, tx, b, a, ty] or null if degenerate.
function estimateSimilarityTransform(srcPoints) {
  let srcMeanX = 0;
  let srcMeanY = 0;
  let dstMeanX = 0;
  let dstMeanY = 0;
  for (let i = 0; i < 5; i++) {
    srcMeanX += srcPoints[i][0];
    srcMeanY += srcPoints[i][1];
    dstMeanX += ferRefPoints[i][0];
    dstMeanY += ferRefPoints[i][1];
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
    const dx = ferRefPoints[i][0] - dstMeanX;
    const dy = ferRefPoints[i][1] - dstMeanY;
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
  if (logits.length < ferClassCount) return Number.NaN;
  let maxLogit = -Infinity;
  for (let i = 0; i < ferClassCount; i++) {
    if (logits[i] > maxLogit) maxLogit = logits[i];
  }
  let sumExp = 0;
  let happyExp = 0;
  for (let i = 0; i < ferClassCount; i++) {
    const e = Math.exp(logits[i] - maxLogit);
    sumExp += e;
    if (i === ferHappyIndex) happyExp = e;
  }
  return sumExp > 0 ? happyExp / sumExp : Number.NaN;
}

function readBitmap(bitmap, width, height) {
  bitmapContext ??= new OffscreenCanvas(width, height).getContext("2d", {
    alpha: false,
    willReadFrequently: true,
  });
  if (!bitmapContext) throw new Error("Unable to read camera frame");
  if (bitmapContext.canvas.width !== width) bitmapContext.canvas.width = width;
  if (bitmapContext.canvas.height !== height) bitmapContext.canvas.height = height;
  bitmapContext.drawImage(bitmap, 0, 0, width, height);
  return bitmapContext.getImageData(0, 0, width, height);
}

async function loadAssets() {
  const total = assets.reduce((sum, asset) => sum + asset.bytes, 0);
  let loaded = 0;
  let lastPercent = 0;

  const downloads = await Promise.all(assets.map(async ({ name, bytes }) => {
    let credited = 0;
    const report = (size) => {
      loaded += size - credited;
      credited = size;
      const percent = Math.min(100, Math.floor((loaded / total) * 100));
      if (percent !== lastPercent) {
        lastPercent = percent;
        self.postMessage({ kind: "download", percent });
      }
    };

    const attempt = async (cache) => {
      loaded -= credited;
      credited = 0;
      const response = await fetch(name, { cache });
      if (!response.ok || !response.body) {
        throw new Error(`Unable to load ${name} (HTTP ${response.status})`);
      }

      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
        report(size);
      }

      if (size !== bytes) {
        throw new Error(
          `Unexpected size for ${name}: expected ${bytes} bytes, received ${size}. ` +
            "A line-ending-converted checkout changes the byte length; see .gitattributes.",
        );
      }
      return chunks;
    };

    try {
      // force-cache keeps repeat booth starts fast, but these assets are served
      // immutable, so a cache entry written from a mangled or older copy would
      // fail the size check forever; revalidate once before giving up.
      return await attempt("force-cache");
    } catch {
      return await attempt("reload");
    }
  }));

  self.postMessage({ kind: "initializing" });
  const [script, yunetModel, ferModel] = downloads;
  const scriptUrl = URL.createObjectURL(new Blob(script, { type: "application/javascript" }));
  try {
    self.importScripts(scriptUrl);
  } finally {
    URL.revokeObjectURL(scriptUrl);
  }

  const cv = self.cv;
  if (!cv.Mat) {
    await new Promise((resolve, reject) => {
      cv.onRuntimeInitialized = resolve;
      cv.onAbort = reject;
    });
  }

  const yunetBytes = new Uint8Array(await new Blob(yunetModel).arrayBuffer());
  cv.FS_createDataFile("/", assets[1].name, yunetBytes, true, false, false);
  const detector = new cv.FaceDetectorYN(
    `/${assets[1].name}`, "", new cv.Size(320, 320),
    confidenceThreshold, nmsThreshold, 5000,
  );

  const ferBytes = new Uint8Array(await new Blob(ferModel).arrayBuffer());
  cv.FS_createDataFile("/", assets[2].name, ferBytes, true, false, false);
  const ferNet = cv.readNetFromONNX(`/${assets[2].name}`);

  self.postMessage({ kind: "ready" });
  return { cv, detector, ferNet };
}

function detect({ cv, detector, ferNet }, frame, options = {}) {
  const isBitmap = frame instanceof ImageBitmap;
  const maxEdge = options.mode === "still"
    ? detectionMaxEdge
    : options.mode === "live"
      ? liveDetectionMaxEdge
      : (isBitmap ? liveDetectionMaxEdge : detectionMaxEdge);
  const scale = Math.min(1, maxEdge / Math.max(frame.width, frame.height));
  const width = Math.max(1, Math.round(frame.width * scale));
  const height = Math.max(1, Math.round(frame.height * scale));
  const size = new cv.Size(width, height);
  const mats = [];

  try {
    const pixels = isBitmap ? readBitmap(frame, width, height) : frame;
    const rgba = cv.matFromImageData(pixels);
    mats.push(rgba);
    let input = rgba;
    if (width !== pixels.width || height !== pixels.height) {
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

    // Copy the rows out of WASM memory before deleting the output Mat.
    const rows = faces.rows === 0 ? new Float32Array() : faces.data32F.slice();

    let smileScores;
    if (options.includeSmile && faces.rows > 0) {
      const rgb = new cv.Mat();
      mats.push(rgb);
      cv.cvtColor(input, rgb, cv.COLOR_RGBA2RGB);

      const ferSize = new cv.Size(ferInputSize, ferInputSize);
      const meanScalar = new cv.Scalar(127.5, 127.5, 127.5);
      const borderScalar = new cv.Scalar(0, 0, 0);
      smileScores = new Float32Array(faces.rows);

      for (let i = 0; i < faces.rows; i++) {
        const offset = i * valuesPerFace;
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

    return smileScores ? { width, height, rows, smileScores } : { width, height, rows };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

const runtime = loadAssets();
runtime.catch(() => self.postMessage({ kind: "error" }));

self.onmessage = async ({ data }) => {
  if (data?.kind !== "detect") return;
  const { id, frame, mode, includeSmile } = data;
  try {
    const result = detect(await runtime, frame, { mode, includeSmile: Boolean(includeSmile) });
    const transfer = [result.rows.buffer];
    if (result.smileScores) transfer.push(result.smileScores.buffer);
    self.postMessage({ kind: "faces", id, ...result }, transfer);
  } catch {
    self.postMessage({ kind: "detection-error", id });
  } finally {
    if (frame instanceof ImageBitmap) frame.close();
  }
};
