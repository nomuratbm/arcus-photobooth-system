import { aggregateRatio } from "@/lib/scoring";
import type { Face } from "@/lib/overlay";
import type { FaceAnalysis } from "@/lib/contracts";
import type { DetectedFace, DetectFacesOptions } from "@/lib/vision/detect-faces";

/**
 * Captures one JPEG from the live video, cropped to the agreed 4:3 landscape
 * aspect. A standard 16:9 webcam is trimmed at the sides (e.g. 1280x720
 * becomes 960x720). The crop is centered; mirroring is applied so the output
 * matches what the guest saw.
 */
export function captureJpeg(video: HTMLVideoElement): Promise<Blob> {
  const srcWidth = video.videoWidth;
  const srcHeight = video.videoHeight;
  if (!srcWidth || !srcHeight) {
    return Promise.reject(new Error("Camera is not ready."));
  }

  // Target aspect: width/height = 4/3 (landscape).
  const srcAspect = srcWidth / srcHeight;
  const targetAspect = 4 / 3;

  let cropWidth: number;
  let cropHeight: number;
  if (srcAspect > targetAspect) {
    // Source is too wide: trim the sides, keep full height.
    cropHeight = srcHeight;
    cropWidth = Math.floor(srcHeight * targetAspect);
  } else {
    // Source is too tall (or exactly 4:3): trim top/bottom, keep full width.
    cropWidth = srcWidth;
    cropHeight = Math.floor(srcWidth / targetAspect);
  }

  const cropX = Math.floor((srcWidth - cropWidth) / 2);
  const cropY = Math.floor((srcHeight - cropHeight) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = cropWidth;
  canvas.height = cropHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    return Promise.reject(new Error("Could not capture the photo."));
  }

  // Mirror horizontally (the live preview is mirrored on screen).
  context.translate(cropWidth, 0);
  context.scale(-1, 1);
  context.drawImage(
    video,
    cropX, cropY, cropWidth, cropHeight,
    0, 0, cropWidth, cropHeight,
  );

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
  detectFaces: (frame: ImageBitmap, options?: DetectFacesOptions) => Promise<DetectedFace[]>,
): Promise<{ blob: Blob; analysis: FaceAnalysis }> {
  const blob = await captureJpeg(video);
  const bitmap = await createImageBitmap(blob);
  try {
    // detectFaces transfers the bitmap to the vision worker, which detaches it
    // here: a transferred ImageBitmap silently reports width/height of 0.
    // Read the dimensions before the transfer, never after.
    const { width, height } = bitmap;
    const detectedFaces = await detectFaces(bitmap, { mode: "still", includeSmile: true });
    const smileRatio = aggregateRatio(detectedFaces);
    if (detectedFaces.length === 0 || smileRatio === null) {
      throw new Error("No usable face was detected. Face the camera and try again.");
    }
    const faces: Face[] = detectedFaces.map(({ smileScore: _s, ...wireFace }) => wireFace);
    return {
      blob,
      analysis: { width, height, smileRatio, faces },
    };
  } finally {
    bitmap.close();
  }
}
