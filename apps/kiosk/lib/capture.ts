import { aggregateRatio } from "@/lib/scoring";
import type { Face } from "@/lib/overlay";
import type { FaceAnalysis } from "@/lib/contracts";

export function captureJpeg(video: HTMLVideoElement): Promise<Blob> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) {
    return Promise.reject(new Error("Camera is not ready."));
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    return Promise.reject(new Error("Could not capture the photo."));
  }

  context.translate(width, 0);
  context.scale(-1, 1);
  context.drawImage(video, 0, 0, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Could not capture the photo."));
          return;
        }
        resolve(blob);
      },
      "image/jpeg",
      0.92,
    );
  });
}

/**
 * Captures one mirrored JPEG and analyzes that exact retained frame.
 *
 * The same bytes are decoded for still detection so the returned landmarks and
 * `smileRatio` describe the image that will be uploaded (and re-uploaded on
 * retry), never a different instant. Rejects unless at least one face yields a
 * usable pose, matching the shared scoring the Presign Lambda applies.
 */
export async function captureAnalyzedJpeg(
  video: HTMLVideoElement,
  detectFaces: (frame: ImageBitmap) => Promise<Face[]>,
): Promise<{ blob: Blob; analysis: FaceAnalysis }> {
  const blob = await captureJpeg(video);
  const bitmap = await createImageBitmap(blob);
  try {
    const faces = await detectFaces(bitmap);
    const smileRatio = aggregateRatio(faces);
    if (faces.length === 0 || smileRatio === null) {
      throw new Error("No usable face was detected. Face the camera and try again.");
    }
    return {
      blob,
      analysis: { width: bitmap.width, height: bitmap.height, smileRatio, faces },
    };
  } finally {
    bitmap.close();
  }
}
