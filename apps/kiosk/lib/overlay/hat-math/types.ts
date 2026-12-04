// AUTO-GENERATED from shared/hat-math — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
/**
 * Shared geometry types for hat placement.
 *
 * All coordinates are in PIXELS of the image the face was detected on.
 * "Left" and "right" always mean left and right AS SEEN IN THE IMAGE
 * (not the subject's own left/right). On an upright, unmirrored face
 * `leftEye.x < rightEye.x`.
 *
 * NOTE: the canonical Face definition belongs in shared/contracts.md (v2).
 * Keep this file in sync with it.
 */

export interface Point {
  x: number;
  y: number;
}

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Face {
  box: FaceBox;
  /** Detector confidence, 0..1. */
  confidence: number;
  leftEye: Point;
  rightEye: Point;
  nose: Point;
  mouthLeft: Point;
  mouthRight: Point;
}

/**
 * Where and how to draw one hat.
 * (cx, cy) is the BRIM ANCHOR: the point of the hat image given by
 * `HatConfig.anchor` is placed exactly here.
 */
export interface HatTransform {
  /** Brim anchor x, image pixels. */
  cx: number;
  /** Brim anchor y, image pixels. */
  cy: number;
  /** Rendered hat width in image pixels (height follows the asset's aspect ratio). */
  width: number;
  /** Clockwise rotation in a y-down coordinate system, radians. Matches canvas `rotate()`. */
  rotationRad: number;
  /** Same rotation in degrees. Matches Sharp `rotate()`. */
  rotationDeg: number;
}

/** Fractional point inside the hat image (0..1 on each axis, from top-left). */
export interface HatAnchor {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}
