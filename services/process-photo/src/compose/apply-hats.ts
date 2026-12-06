import sharp, { type OverlayOptions } from 'sharp';
import {
  HAT_CONFIG,
  computeHatTransform,
  hatSize,
  rotatedTopLeft,
  type Face,
  type HatConfig,
} from '../../../../shared/hat-math/index.js';

export interface ApplyHatsOptions {
  /** Override the shared hat config (tests and tuning only). */
  config?: Readonly<HatConfig>;
  /** Called for every face that gets no hat (unusable face, off-image, or error). */
  onSkip?: (index: number, reason: string) => void;
}

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

interface PlacedHat {
  input: Buffer;
  left: number;
  top: number;
}

/**
 * Builds the overlay for one face: resize → rotate → clip to the image.
 * Returns null when the hat would be entirely outside the image.
 */
async function buildHatOverlay(
  hat: Buffer,
  hatW: number,
  hatH: number,
  face: Face,
  imageW: number,
  imageH: number,
  config: Readonly<HatConfig>,
): Promise<PlacedHat | string> {
  const t = computeHatTransform(face, config);
  if (!t) return 'unusable face';

  const size = hatSize(t, { width: hatW, height: hatH });
  const w = Math.round(size.width);
  const h = Math.round(size.height);
  if (w < 2 || h < 2) return 'hat too small';
  if (w > imageW * 4 || h > imageH * 4) return 'hat implausibly large';
  const exact = { width: w, height: h };

  // Resize in its own pipeline: Sharp always rotates BEFORE resizing within one pipeline.
  const resized = await sharp(hat).resize(w, h, { fit: 'fill' }).png().toBuffer();

  let rotated = resized;
  let rotW = w;
  let rotH = h;
  if (Math.abs(t.rotationDeg) >= 0.01) {
    const out = await sharp(resized)
      .rotate(t.rotationDeg, { background: TRANSPARENT })
      .png()
      .toBuffer({ resolveWithObject: true });
    rotated = out.data;
    rotW = out.info.width;
    rotH = out.info.height;
  }

  const tl = rotatedTopLeft(t, exact, { width: rotW, height: rotH }, config.anchor);
  const left = Math.round(tl.x);
  const top = Math.round(tl.y);

  // Clip to the image so faces near an edge never make composite() fail.
  const x0 = Math.max(0, left);
  const y0 = Math.max(0, top);
  const x1 = Math.min(imageW, left + rotW);
  const y1 = Math.min(imageH, top + rotH);
  if (x1 <= x0 || y1 <= y0) return 'hat outside the image';

  if (x0 === left && y0 === top && x1 === left + rotW && y1 === top + rotH) {
    return { input: rotated, left, top };
  }
  const clipped = await sharp(rotated)
    .extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 })
    .png()
    .toBuffer();
  return { input: clipped, left: x0, top: y0 };
}

/** Width/height after EXIF auto-orientation. */
async function orientedSize(image: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(image).metadata();
  if (!meta.width || !meta.height) throw new Error('Could not read the photo size.');
  const swap = (meta.orientation ?? 1) >= 5;
  return swap ? { width: meta.height, height: meta.width } : { width: meta.width, height: meta.height };
}

/**
 * Draws a Santa hat on every face, in a single composite call.
 *
 * @param image  The guest photo. Face coordinates must be in this image's pixels (after
 *               auto-orientation). Scale the faces first if the sizes differ.
 * @param faces  Faces from the stored analysis.
 * @param hat    The hat PNG (transparent, brim along the bottom).
 * @returns      A lossless PNG of the same size with the hats drawn. If no face could
 *               get a hat, the original buffer is returned unchanged.
 */
export async function applyHats(
  image: Buffer,
  faces: Face[],
  hat: Buffer,
  options: ApplyHatsOptions = {},
): Promise<Buffer> {
  const config = options.config ?? HAT_CONFIG;
  const { width: imageW, height: imageH } = await orientedSize(image);
  const hatMeta = await sharp(hat).metadata();
  if (!hatMeta.width || !hatMeta.height) throw new Error('Could not read the hat image size.');

  const overlays: OverlayOptions[] = [];
  const list = Array.isArray(faces) ? faces : [];
  for (let i = 0; i < list.length; i++) {
    try {
      const placed = await buildHatOverlay(hat, hatMeta.width, hatMeta.height, list[i], imageW, imageH, config);
      if (typeof placed === 'string') {
        options.onSkip?.(i, placed);
        continue;
      }
      overlays.push(placed);
    } catch (err) {
      options.onSkip?.(i, err instanceof Error ? err.message : String(err));
    }
  }

  if (overlays.length === 0) return image;

  return sharp(image)
    .rotate() // auto-orient (no-op if already oriented)
    .composite(overlays)
    .png({ compressionLevel: 1 })
    .toBuffer();
}
