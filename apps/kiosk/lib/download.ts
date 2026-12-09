import type { PrintPhoto } from "@/lib/contracts";

/**
 * Downloads finished strips and raw shots. Strips are JPEGs on CloudFront (no
 * CORS headers) and raw shots are private, so both kinds are re-fetched through
 * the same-origin /api/photo proxy (relative URLs). Strips are re-encoded in a
 * canvas for printing; raw shots are saved as the original bytes.
 */

/** The parts either download path needs; `PrintPhoto` and `RawPhoto` both fit. */
type Downloadable = { photoId: string; url: string; sessionId?: string };

async function fetchJpeg(photo: Downloadable): Promise<Blob> {
  const source = photo.url.startsWith("/")
    ? photo.url // raw shots and dev samples: already same-origin proxy paths
    : `/api/photo?id=${encodeURIComponent(photo.sessionId ?? photo.photoId)}`;
  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`Could not fetch ${photo.photoId} (${response.status})`);
  }
  return response.blob();
}

async function convertToPng(jpeg: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(jpeg);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D context unavailable");
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!png) throw new Error("PNG encoding failed");
    return png;
  } finally {
    bitmap.close();
  }
}

/** Saves the full-resolution final strip as `{photoId}.jpg` without re-encoding. */
export async function saveStripAsJpeg(photo: Downloadable): Promise<void> {
  saveBlob(await fetchJpeg(photo), `${photo.photoId}.jpg`);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Saves each strip as `{photoId}.png`; returns how many downloads failed. */
export async function downloadStripsAsPng(photos: PrintPhoto[]): Promise<number> {
  let failures = 0;
  for (const photo of photos) {
    try {
      const png = await convertToPng(await fetchJpeg(photo));
      saveBlob(png, `${photo.photoId}.png`);
    } catch (error) {
      failures += 1;
      console.error(`[print] PNG download failed for ${photo.photoId}:`, error);
    }
  }
  return failures;
}

/**
 * Saves raw camera shots as `{photoId}-{shot}.jpg`, byte for byte.
 *
 * Deliberately no canvas round-trip: these files feed smile-ratio calibration
 * and detector acceptance, so they have to stay exactly what the capture
 * produced and the pipeline consumed. Returns how many downloads failed.
 */
export async function saveRawShots(shots: readonly Downloadable[]): Promise<number> {
  let failures = 0;
  for (const shot of shots) {
    try {
      saveBlob(await fetchJpeg(shot), `${shot.photoId}.jpg`);
    } catch (error) {
      failures += 1;
      console.error(`[print] raw shot download failed for ${shot.photoId}:`, error);
    }
  }
  return failures;
}
