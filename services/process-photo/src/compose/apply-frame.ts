import sharp from 'sharp';
import { ComposeError } from './errors.js';

export type Verdict = 'nice' | 'naughty';
export type PhotoFit = 'canvas' | 'window';

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface VerdictFrames {
  nice?: Buffer;
  naughty?: Buffer;
}

/** Final image size (portrait). Frames must be exactly this size. */
export const OUTPUT_SIZE = Object.freeze({ width: 1200, height: 1600 });

/**
 * The transparent photo window of assets/frames/default/{nice,naughty}.png
 * (measured: x 57..1142, y 85..1354), widened by 2 px on each side so the photo
 * tucks under the gold border with no gap.
 */
export const FRAME_WINDOW: Readonly<Rect> = Object.freeze({ left: 55, top: 83, width: 1090, height: 1274 });

export interface ApplyFrameOptions {
  /**
   * 'canvas' (default): cover-fit the photo to the full 1200×1600; the frame's
   * border and verdict panel cover its edges.
   * 'window': cover-fit the photo into `window` only, so nothing of the photo is
   * hidden behind the verdict panel.
   */
  photoFit?: PhotoFit;
  /** Photo window used when photoFit is 'window'. */
  window?: Rect;
  /** Canvas colour behind the photo in 'window' mode (hidden by an opaque frame). */
  background?: { r: number; g: number; b: number };
}

/**
 * Fits the photo to the output size and overlays the verdict frame on top of
 * everything (so the frame also covers any hat that reaches its border).
 *
 * @returns A lossless PNG, 1200×1600. The caller encodes the final JPEG.
 * @throws ComposeError('ASSET_MISSING') if the frame for the verdict is missing.
 */
export async function applyFrame(
  image: Buffer,
  verdict: Verdict,
  frames: VerdictFrames,
  options: ApplyFrameOptions = {},
): Promise<Buffer> {
  if (verdict !== 'nice' && verdict !== 'naughty') {
    throw new ComposeError('INTERNAL', `Unknown verdict: ${String(verdict)}`);
  }
  const frameSource = frames?.[verdict];
  if (!frameSource || frameSource.length === 0) {
    throw new ComposeError('ASSET_MISSING', `Frame for verdict "${verdict}" is missing.`);
  }

  const { width, height } = OUTPUT_SIZE;
  const frame = await ensureSize(frameSource, width, height);
  const fit = options.photoFit ?? 'canvas';

  if (fit === 'canvas') {
    return sharp(image)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .composite([{ input: frame, left: 0, top: 0 }])
      .png({ compressionLevel: 1 })
      .toBuffer();
  }

  const win = clampRect(options.window ?? FRAME_WINDOW, width, height);
  const photo = await sharp(image)
    .rotate()
    .resize(win.width, win.height, { fit: 'cover', position: 'centre' })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const bg = options.background ?? { r: 11, g: 42, b: 30 };

  return sharp({ create: { width, height, channels: 4, background: { ...bg, alpha: 1 } } })
    .composite([
      { input: photo, left: win.left, top: win.top },
      { input: frame, left: 0, top: 0 },
    ])
    .png({ compressionLevel: 1 })
    .toBuffer();
}

async function ensureSize(png: Buffer, width: number, height: number): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  if (meta.width === width && meta.height === height) return png;
  return sharp(png).resize(width, height, { fit: 'fill' }).png().toBuffer();
}

function clampRect(r: Rect, width: number, height: number): Rect {
  const left = Math.max(0, Math.min(width - 1, Math.round(r.left)));
  const top = Math.max(0, Math.min(height - 1, Math.round(r.top)));
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.round(r.width))),
    height: Math.max(1, Math.min(height - top, Math.round(r.height))),
  };
}
