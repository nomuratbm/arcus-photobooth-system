/**
 * Captures one JPEG from the live video, cropped to the agreed 3:4 portrait
 * aspect (contracts v2). The crop is centered, matching the oval face guide
 * on screen. Mirroring is applied so the output matches what the guest saw.
 */
export function captureJpeg(video: HTMLVideoElement): Promise<Blob> {
  const srcWidth = video.videoWidth;
  const srcHeight = video.videoHeight;
  if (!srcWidth || !srcHeight) {
    return Promise.reject(new Error("Camera is not ready."));
  }

  // Target aspect: width/height = 3/4 (portrait).
  const srcAspect = srcWidth / srcHeight;
  const targetAspect = 3 / 4;

  let cropWidth: number;
  let cropHeight: number;
  if (srcAspect > targetAspect) {
    // Source is too wide: trim the sides, keep full height.
    cropHeight = srcHeight;
    cropWidth = Math.floor(srcHeight * targetAspect);
  } else {
    // Source is too tall (or exactly 3:4): trim top/bottom, keep full width.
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