import { useCallback, useEffect, useRef, useState } from "react";
import { createFaceDetector, type DetectFacesOptions } from "./detect-faces";

type VisionStatus =
  | { kind: "download"; percent: number }
  | { kind: "initializing" }
  | { kind: "ready" }
  | { kind: "error" };

function readStatus(message: unknown): VisionStatus | undefined {
  if (typeof message !== "object" || message === null || !("kind" in message)) return;
  switch (message.kind) {
    case "download":
      if ("percent" in message && typeof message.percent === "number") {
        return { kind: "download", percent: message.percent };
      }
      return;
    case "initializing":
    case "ready":
    case "error":
      return { kind: message.kind };
  }
}

export function useVisionLoader() {
  const [status, setStatus] = useState<VisionStatus>({ kind: "download", percent: 0 });
  const [attempt, setAttempt] = useState(0);
  const detectorRef = useRef<ReturnType<typeof createFaceDetector> | null>(null);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const workerUrl = new URL("/vision/loader.js", window.location.origin);
      if (params.has("vision-benchmark")) {
        const edge = params.get("vision-edge");
        if (edge && ["256", "320", "384"].includes(edge)) {
          workerUrl.searchParams.set("edge", edge);
        }
      }
      const worker = new Worker(workerUrl);
      const detector = createFaceDetector(worker);
      detectorRef.current = detector;

      function closeDetector() {
        detectorRef.current = null;
        detector.dispose();
      }

      worker.onmessage = (event: MessageEvent<unknown>) => {
        const next = readStatus(event.data);
        if (next) setStatus(next);
        if (next?.kind === "error") closeDetector();
      };
      worker.onerror = () => {
        setStatus({ kind: "error" });
        closeDetector();
      };
      return closeDetector;
    } catch {
      const timer = window.setTimeout(() => setStatus({ kind: "error" }), 0);
      return () => window.clearTimeout(timer);
    }
  }, [attempt]);

  const detectFaces = useCallback(async (frame: ImageData | ImageBitmap, options?: DetectFacesOptions) => {
    if (!detectorRef.current) {
      if (frame instanceof ImageBitmap) frame.close();
      throw new Error("Face detector is unavailable");
    }
    return detectorRef.current.detectFaces(frame, options);
  }, []);

  function retry() {
    setStatus({ kind: "download", percent: 0 });
    setAttempt((previous) => previous + 1);
  }

  return { status, retry, detectFaces };
}
