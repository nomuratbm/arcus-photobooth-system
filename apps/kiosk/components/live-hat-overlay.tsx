import { useEffect, useState, type RefObject } from "react";
import { HatOverlay, type Face } from "@/lib/overlay";

interface LiveHatOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  detectFaces: (frame: ImageBitmap) => Promise<Face[]>;
}

export function LiveHatOverlay({ videoRef, detectFaces }: LiveHatOverlayProps) {
  const [faces, setFaces] = useState<Face[]>([]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const captureCanvas = new OffscreenCanvas(1, 1);
    const captureContext = captureCanvas.getContext("2d", { alpha: false });
    if (!captureContext) return;

    let stopped = false;
    let frameRequest = 0;

    function waitForFrame() {
      if (!stopped) frameRequest = requestAnimationFrame(() => void analyzeFrame());
    }

    async function analyzeFrame() {
      if (stopped || !video) return;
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
        const nextFaces = await detectFaces(bitmap);
        if (!stopped && video.srcObject === source &&
            video.videoWidth === width && video.videoHeight === height) {
          setFaces(nextFaces);
        }
      } catch {
        if (!stopped) setFaces([]);
      } finally {
        // A new frame is sampled only after the previous request settles.
        waitForFrame();
      }
    }

    waitForFrame();
    return () => {
      stopped = true;
      cancelAnimationFrame(frameRequest);
    };
  }, [detectFaces, videoRef]);

  return <HatOverlay videoRef={videoRef} faces={faces} />;
}
