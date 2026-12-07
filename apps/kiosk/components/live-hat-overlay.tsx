import { useEffect, useMemo, useState, type RefObject } from "react";
import { HatOverlay } from "@/lib/overlay";
import { KIOSK_COPY, type LiveHintCode } from "@/lib/kiosk-copy";
import { SmileMeter } from "@/components/smile-meter";
import { aggregateRatio } from "@/lib/scoring";
import type { DetectedFace, DetectFacesOptions } from "@/lib/vision/detect-faces";
import { getLiveHint } from "@/lib/vision/live-hints";
import { smoothFaces } from "@/lib/vision/smooth-faces";

const detectionIntervalMs = 100;
const smileIntervalMs = 500;
const benchmarkDurationMs = 20_000;

interface LiveHatOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  detectFaces: (frame: ImageBitmap, options?: DetectFacesOptions) => Promise<DetectedFace[]>;
}

export function LiveHatOverlay({ videoRef, detectFaces }: LiveHatOverlayProps) {
  const [faces, setFaces] = useState<DetectedFace[]>([]);
  const [hint, setHint] = useState<LiveHintCode | null>(null);
  // The meter reads the same smoothed faces the hats are placed on, and only
  // aggregates faces that carry a FER smileScore so a newly entered face never
  // flashes the legacy mouth-width ratio before its first classifier tick.
  const smileRatio = useMemo(
    () => aggregateRatio(faces.filter((face) => face.smileScore !== undefined)),
    [faces],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const captureCanvas = new OffscreenCanvas(1, 1);
    const captureContext = captureCanvas.getContext("2d", { alpha: false });
    if (!captureContext) return;

    let stopped = false;
    let frameRequest = 0;
    let nextDetectionAt = 0;
    let nextSmileAt = 0;
    let previousFaces: DetectedFace[] = [];
    let previousSource: HTMLVideoElement["srcObject"] = null;
    let previousWidth = 0;
    let previousHeight = 0;
    const params = new URLSearchParams(window.location.search);
    const benchmark = params.has("vision-benchmark");
    const requestedHz = Number(params.get("vision-hz"));
    const intervalMs = benchmark && [8, 10, 12].includes(requestedHz)
      ? 1000 / requestedHz
      : detectionIntervalMs;
    let sampleStart = 0;
    let detections = 0;
    let framesWithFaces = 0;
    let errors = 0;

    function recordSample(faceCount: number | null) {
      if (!benchmark) return;
      const now = performance.now();
      if (!sampleStart) {
        sampleStart = now;
        return;
      }
      if (faceCount === null) errors++;
      else {
        detections++;
        if (faceCount > 0) framesWithFaces++;
      }
      const elapsedMs = now - sampleStart;
      if (elapsedMs < benchmarkDurationMs) return;
      console.table({
        seconds: elapsedMs / 1000,
        detectionsPerSecond: detections * 1000 / elapsedMs,
        detections,
        framesWithFaces,
        errors,
        targetHz: 1000 / intervalMs,
      });
      sampleStart = now;
      detections = 0;
      framesWithFaces = 0;
      errors = 0;
    }

    function waitForFrame() {
      if (!stopped) frameRequest = window.setTimeout(
        () => void analyzeFrame(),
        Math.max(0, nextDetectionAt - performance.now()),
      );
    }

    async function analyzeFrame() {
      if (stopped || !video) return;
      nextDetectionAt = performance.now() + intervalMs;
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        waitForFrame();
        return;
      }

      const source = video.srcObject;
      const width = video.videoWidth;
      const height = video.videoHeight;
      try {
        if (captureCanvas.width !== width) captureCanvas.width = width;
        if (captureCanvas.height !== height) captureCanvas.height = height;
        // Snapshot the current decoded pixels before handing ownership to the worker.
        captureContext?.drawImage(video, 0, 0);
        const bitmap = captureCanvas.transferToImageBitmap();
        const now = performance.now();
        const includeSmile = now >= nextSmileAt;
        if (includeSmile) nextSmileAt = now + smileIntervalMs;
        const nextFaces = await detectFaces(bitmap, { mode: "live", includeSmile });
        if (!stopped && video.srcObject === source &&
            video.videoWidth === width && video.videoHeight === height) {
          recordSample(nextFaces.length);
          if (source !== previousSource || width !== previousWidth || height !== previousHeight) {
            previousFaces = [];
            previousSource = source;
            previousWidth = width;
            previousHeight = height;
          }
          if (nextFaces.length !== previousFaces.length) {
            nextSmileAt = 0;
          }
          previousFaces = smoothFaces(previousFaces, nextFaces);
          setFaces(previousFaces);
          setHint(getLiveHint(nextFaces, width));
        }
      } catch {
        if (!stopped) {
          recordSample(null);
          previousFaces = [];
          setFaces([]);
          setHint(null);
        }
      } finally {
        // A new frame is sampled only after the previous request settles.
        waitForFrame();
      }
    }

    waitForFrame();
    return () => {
      stopped = true;
      window.clearTimeout(frameRequest);
    };
  }, [detectFaces, videoRef]);

  return (
    <>
      <HatOverlay videoRef={videoRef} faces={faces} />
      {smileRatio !== null ? <SmileMeter ratio={smileRatio} /> : null}
      <div role="status" className="pointer-events-none absolute inset-x-0 top-4 flex justify-center px-4">
        {hint && <p className="rounded-full bg-black/65 px-4 py-2 text-center text-sm text-white">
          {KIOSK_COPY.liveHints[hint]}
        </p>}
      </div>
    </>
  );
}
