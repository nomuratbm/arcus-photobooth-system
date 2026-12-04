import {
  mirrorFace,
  type Face,
  type HatTransform,
} from "./hat-math/index.js";

export type ObjectFitMode = "cover" | "contain";

export interface OverlayViewport {
  /** Intrinsic width of the camera frame or source image in pixels. */
  videoWidth: number;
  /** Intrinsic height of the camera frame or source image in pixels. */
  videoHeight: number;
  /** Rendered CSS width of the video/overlay container. */
  cssWidth: number;
  /** Rendered CSS height of the video/overlay container. */
  cssHeight: number;
  /** Screen pixel ratio (`window.devicePixelRatio`), defaults to 1. */
  dpr?: number;
  /** True when the underlying `<video>` is mirrored (`-scale-x-100`). Defaults to true. */
  mirrored?: boolean;
  /** Matches CSS `object-cover` (default) or `object-contain`. */
  fit?: ObjectFitMode;
}

export interface DisplayMapping {
  videoWidth: number;
  videoHeight: number;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  /** Backing-store canvas width in device pixels (`Math.round(cssWidth * dpr)`). */
  backingWidth: number;
  /** Backing-store canvas height in device pixels (`Math.round(cssHeight * dpr)`). */
  backingHeight: number;
  /** Uniform scale from video pixels to CSS pixels. */
  scale: number;
  /** Horizontal CSS-pixel offset of the fitted video inside the container. */
  offsetX: number;
  /** Vertical CSS-pixel offset of the fitted video inside the container. */
  offsetY: number;
  mirrored: boolean;
}

/**
 * Computes the mapping from raw video pixel coordinates (`videoWidth × videoHeight`)
 * to the overlay container's CSS pixels (`cssWidth × cssHeight`) and backing store.
 * Returns null if either the video or the container has zero/invalid dimensions.
 */
export function computeDisplayMapping(viewport: OverlayViewport): DisplayMapping | null {
  const { videoWidth, videoHeight, cssWidth, cssHeight } = viewport;
  if (
    !(videoWidth > 0) ||
    !(videoHeight > 0) ||
    !(cssWidth > 0) ||
    !(cssHeight > 0) ||
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    !Number.isFinite(cssWidth) ||
    !Number.isFinite(cssHeight)
  ) {
    return null;
  }

  const rawDpr = viewport.dpr ?? 1;
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const fit = viewport.fit ?? "cover";
  const mirrored = viewport.mirrored ?? true;

  const scaleX = cssWidth / videoWidth;
  const scaleY = cssHeight / videoHeight;
  const scale = fit === "contain" ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);

  const offsetX = (cssWidth - videoWidth * scale) / 2;
  const offsetY = (cssHeight - videoHeight * scale) / 2;

  return {
    videoWidth,
    videoHeight,
    cssWidth,
    cssHeight,
    dpr,
    backingWidth: Math.max(1, Math.round(cssWidth * dpr)),
    backingHeight: Math.max(1, Math.round(cssHeight * dpr)),
    scale,
    offsetX,
    offsetY,
    mirrored,
  };
}

/**
 * Prepares a detected face in oriented/mirrored video pixel coordinates so
 * `computeHatTransform` runs in the exact coordinate frame the viewer sees.
 */
export function prepareFaceForDisplay(face: Face, mapping: DisplayMapping): Face {
  return mapping.mirrored ? mirrorFace(face, mapping.videoWidth) : face;
}

/**
 * Maps a `HatTransform` computed in video pixel space into the overlay's CSS
 * coordinate space. Rotation is preserved because `object-cover` / `object-contain`
 * scales both axes uniformly.
 */
export function mapHatTransformToDisplay(
  transform: HatTransform,
  mapping: DisplayMapping,
): HatTransform {
  return {
    cx: mapping.offsetX + transform.cx * mapping.scale,
    cy: mapping.offsetY + transform.cy * mapping.scale,
    width: transform.width * mapping.scale,
    rotationRad: transform.rotationRad,
    rotationDeg: transform.rotationDeg,
  };
}
