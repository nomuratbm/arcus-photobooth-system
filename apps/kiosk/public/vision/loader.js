const assets = [
  { name: "opencv-5.1.0.js", bytes: 15855937 },
  { name: "face_detection_yunet_2023mar.onnx", bytes: 232589 },
];

async function loadAssets() {
  const total = assets.reduce((sum, asset) => sum + asset.bytes, 0);
  let loaded = 0;
  let lastPercent = 0;

  const downloads = await Promise.all(assets.map(async ({ name, bytes }) => {
    const response = await fetch(name, { cache: "force-cache" });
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
      loaded += value.byteLength;
      const percent = Math.min(100, Math.floor((loaded / total) * 100));
      if (percent !== lastPercent) {
        lastPercent = percent;
        self.postMessage({ kind: "download", percent });
      }
    }

    if (size !== bytes) throw new Error(`Unexpected size for ${name}`);
    return chunks;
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
  // Construct once to verify that the pinned model can be opened by this build.
  const detector = new cv.FaceDetectorYN(
    `/${assets[1].name}`, "", new cv.Size(320, 320), 0.9, 0.3, 5000,
  );
  detector.delete();
  self.postMessage({ kind: "ready" });
}

loadAssets().catch(() => self.postMessage({ kind: "error" }));
