import {
  HAT_CONFIG,
  computeHatTransform,
  hatDrawRect,
  hatSize,
  type Face,
  type HatConfig,
  type HatTransform,
} from "./hat-math/index.js";
import {
  computeDisplayMapping,
  mapHatTransformToDisplay,
  prepareFaceForDisplay,
  type OverlayViewport,
} from "./display-transform.js";

/**
 * Minimal structural 2D context interface so the exact same drawing module runs
 * in the browser (`CanvasRenderingContext2D`) and in Node (`@napi-rs/canvas`)
 * for the preview-versus-final match test.
 */
export interface CanvasContext2DLike {
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  imageSmoothingEnabled?: boolean;
  imageSmoothingQuality?: "low" | "medium" | "high";
}

export interface HatImageLike {
  readonly width: number;
  readonly height: number;
  readonly naturalWidth?: number;
  readonly naturalHeight?: number;
}

export interface DrawHatsOptions {
  config?: Readonly<HatConfig>;
}

/**
 * Draws one pre-computed `HatTransform` onto `ctx` (in whatever coordinate space
 * `ctx` is currently configured for).
 */
export function drawSingleHat(
  ctx: CanvasContext2DLike,
  transform: HatTransform,
  hatImage: HatImageLike,
  config: Readonly<HatConfig> = HAT_CONFIG,
): boolean {
  const imgW = hatImage.naturalWidth || hatImage.width;
  const imgH = hatImage.naturalHeight || hatImage.height;
  if (!(imgW > 0) || !(imgH > 0)) return false;
  const size = hatSize(transform, { width: imgW, height: imgH });
  if (!(size.width >= 1) || !(size.height >= 1)) return false;

  const rect = hatDrawRect(size, config.anchor);
  ctx.save();
  ctx.translate(transform.cx, transform.cy);
  if (Math.abs(transform.rotationRad) > 1e-6) {
    ctx.rotate(transform.rotationRad);
  }
  ctx.drawImage(hatImage, rect.x, rect.y, rect.width, rect.height);
  ctx.restore();
  return true;
}

/**
 * Draws hats directly in 1:1 image pixel coordinates (no mirroring or cover-fit).
 * Used when rendering onto a canvas of the exact source image size (including
 * the preview-versus-final match test against Sharp).
 *
 * @returns Number of hats drawn.
 */
export function drawHatsOnImageSpace(
  ctx: CanvasContext2DLike,
  faces: readonly Face[],
  hatImage: HatImageLike,
  options: DrawHatsOptions = {},
): number {
  const config = options.config ?? HAT_CONFIG;
  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) {
    ctx.imageSmoothingQuality = "high";
  }

  let drawn = 0;
  for (const face of faces) {
    const transform = computeHatTransform(face, config);
    if (!transform) continue;
    if (drawSingleHat(ctx, transform, hatImage, config)) {
      drawn += 1;
    }
  }
  return drawn;
}

/**
 * Clears the overlay canvas, applies `devicePixelRatio` scaling, maps every face
 * from raw video pixels into the fitted (`object-cover` / `object-contain`) and
 * optionally mirrored display rectangle, and draws a Santa hat on each face.
 *
 * Note: ensure the canvas element's `width` and `height` match
 * `mapping.backingWidth` and `mapping.backingHeight` before calling.
 *
 * @returns Number of hats drawn.
 */
export function drawHatsOverlay(
  ctx: CanvasContext2DLike,
  faces: readonly Face[],
  hatImage: HatImageLike,
  viewport: OverlayViewport,
  options: DrawHatsOptions = {},
): number {
  const mapping = computeDisplayMapping(viewport);
  if (!mapping) return 0;

  const config = options.config ?? HAT_CONFIG;
  ctx.setTransform(mapping.dpr, 0, 0, mapping.dpr, 0, 0);
  ctx.clearRect(0, 0, mapping.cssWidth, mapping.cssHeight);
  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) {
    ctx.imageSmoothingQuality = "high";
  }

  let drawn = 0;
  for (const rawFace of faces) {
    const displayFace = prepareFaceForDisplay(rawFace, mapping);
    const videoTransform = computeHatTransform(displayFace, config);
    if (!videoTransform) continue;
    const cssTransform = mapHatTransformToDisplay(videoTransform, mapping);
    if (drawSingleHat(ctx, cssTransform, hatImage, config)) {
      drawn += 1;
    }
  }
  return drawn;
}
