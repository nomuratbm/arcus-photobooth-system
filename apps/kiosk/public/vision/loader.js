const assets = [
  { name: "opencv-5.1.0.js", bytes: 15855937 },
  { name: "face_detection_yunet_2023mar.onnx", bytes: 232589 },
];
const detectionMaxEdge = 640;
const benchmarkEdge = Number(new URL(self.location.href).searchParams.get("edge"));
const liveDetectionMaxEdge = [256, 320, 384].includes(benchmarkEdge) ? benchmarkEdge : 320;
const confidenceThreshold = 0.85;
const nmsThreshold = 0.3;
let bitmapContext;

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
  const [script, model] = downloads;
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

  const modelBytes = new Uint8Array(await new Blob(model).arrayBuffer());
  cv.FS_createDataFile("/", assets[1].name, modelBytes, true, false, false);
  const detector = new cv.FaceDetectorYN(
    `/${assets[1].name}`, "", new cv.Size(320, 320),
    confidenceThreshold, nmsThreshold, 5000,
  );
  self.postMessage({ kind: "ready" });
  return { cv, detector };
}

function detect({ cv, detector }, frame) {
  const isBitmap = frame instanceof ImageBitmap;
  const maxEdge = isBitmap ? liveDetectionMaxEdge : detectionMaxEdge;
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
    return { width, height, rows };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

const runtime = loadAssets();
runtime.catch(() => self.postMessage({ kind: "error" }));

self.onmessage = async ({ data }) => {
  if (data?.kind !== "detect") return;
  const { id, frame } = data;
  try {
    const result = detect(await runtime, frame);
    self.postMessage({ kind: "faces", id, ...result }, [result.rows.buffer]);
  } catch {
    self.postMessage({ kind: "detection-error", id });
  } finally {
    if (frame instanceof ImageBitmap) frame.close();
  }
};
