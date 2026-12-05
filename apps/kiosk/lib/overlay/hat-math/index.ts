// AUTO-GENERATED from shared/hat-math — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
/**
 * shared/hat-math
 *
 * Pure hat-placement math shared by the kiosk live preview (canvas) and the
 * processing Lambda (Sharp). No browser, Node or Sharp dependencies.
 */
import { HAT_CONFIG, type HatConfig } from './hat-config.js';
import type { Face, HatAnchor, HatTransform, Point, Size } from './types.js';

export { HAT_CONFIG } from './hat-config.js';
export type { HatConfig } from './hat-config.js';
export type { Face, FaceBox, HatAnchor, HatTransform, Point, Size } from './types.js';

const isFiniteNumber = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isFinitePoint = (p: Point | undefined): p is Point =>
  !!p && isFiniteNumber(p.x) && isFiniteNumber(p.y);

/**
 * Computes where to draw the hat for one face.
 *
 * Returns null when the face is unusable (missing or non-finite landmarks, or
 * eyes closer than `minEyeDistancePx`). Callers skip those faces.
 *
 * Rules (see shared/contracts.md, "Hat placement"):
 * - rotation θ = angle of the eye line (left eye → right eye)
 * - up u = (sin θ, −cos θ), perpendicular to the eye line, toward the top of the head
 * - d' = max(eye distance, box.width × boxWidthToEyeDistance)
 * - width = widthPerEyeDistance × d'
 * - anchor = eyeMid + u·brimOffset·d' − e·yawShift·yaw·d'
 *   where yaw = dot(nose − eyeMid, e) / d, clamped to ±maxYaw
 */
export function computeHatTransform(
  face: Face,
  config: Readonly<HatConfig> = HAT_CONFIG,
): HatTransform | null {
  if (!face) return null;
  let left = face.leftEye;
  let right = face.rightEye;
  if (!isFinitePoint(left) || !isFinitePoint(right)) return null;

  // Defensive: if eyes arrive swapped (right eye on the image left), the
  // eye-line angle would be ~180° and the hat would be upside down.
  if (right.x < left.x) [left, right] = [right, left];

  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const eyeDistance = Math.hypot(dx, dy);
  if (!(eyeDistance >= config.minEyeDistancePx)) return null;

  const theta = Math.atan2(dy, dx);
  const ex = dx / eyeDistance; // unit vector along the eye line
  const ey = dy / eyeDistance;
  const ux = Math.sin(theta); // unit vector toward the top of the head
  const uy = -Math.cos(theta);

  const midX = (left.x + right.x) / 2;
  const midY = (left.y + right.y) / 2;

  const boxWidth = face.box && isFiniteNumber(face.box.width) ? face.box.width : 0;
  const effective = Math.max(eyeDistance, boxWidth * config.boxWidthToEyeDistance);

  let yaw = 0;
  if (isFinitePoint(face.nose)) {
    yaw = ((face.nose.x - midX) * ex + (face.nose.y - midY) * ey) / eyeDistance;
    yaw = Math.max(-config.maxYaw, Math.min(config.maxYaw, yaw));
  }

  const up = config.brimOffsetPerEyeDistance * effective;
  const side = -config.yawShift * yaw * effective;

  return {
    cx: midX + ux * up + ex * side,
    cy: midY + uy * up + ey * side,
    width: config.widthPerEyeDistance * effective,
    rotationRad: theta,
    rotationDeg: (theta * 180) / Math.PI,
  };
}

/** Rendered hat size for a transform, keeping the asset's aspect ratio. */
export function hatSize(transform: HatTransform, asset: Size): Size {
  return {
    width: transform.width,
    height: (transform.width * asset.height) / asset.width,
  };
}

/**
 * Canvas drawing rectangle in the hat's LOCAL frame. Use as:
 *   ctx.translate(t.cx, t.cy); ctx.rotate(t.rotationRad);
 *   ctx.drawImage(img, r.x, r.y, r.width, r.height);
 */
export function hatDrawRect(
  size: Size,
  anchor: HatAnchor = HAT_CONFIG.anchor,
): { x: number; y: number; width: number; height: number } {
  return {
    x: -anchor.x * size.width,
    y: -anchor.y * size.height,
    width: size.width,
    height: size.height,
  };
}

/**
 * Top-left paste position for a hat that has been resized to `size` and then
 * rotated about its centre by `transform.rotationDeg` (as Sharp/libvips does),
 * producing an image of `rotated` size (the bounding box of the rotated hat).
 *
 * Pass the ACTUAL rotated dimensions read back from the rotated image; the
 * result is not rounded.
 */
export function rotatedTopLeft(
  transform: HatTransform,
  size: Size,
  rotated: Size,
  anchor: HatAnchor = HAT_CONFIG.anchor,
): Point {
  // Anchor relative to the hat centre, before rotation.
  const vx = anchor.x * size.width - size.width / 2;
  const vy = anchor.y * size.height - size.height / 2;
  const cos = Math.cos(transform.rotationRad);
  const sin = Math.sin(transform.rotationRad);
  // Anchor position inside the rotated image.
  const ax = rotated.width / 2 + vx * cos - vy * sin;
  const ay = rotated.height / 2 + vx * sin + vy * cos;
  return { x: transform.cx - ax, y: transform.cy - ay };
}

/** Bounding box size of a w×h rectangle rotated by `rad`. */
export function rotatedBounds(size: Size, rad: number): Size {
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    width: size.width * c + size.height * s,
    height: size.width * s + size.height * c,
  };
}

/**
 * Mirrors a face horizontally inside an image of the given width
 * (x → width − x) and swaps left/right landmarks so "left" still means
 * "left as seen in the (mirrored) image".
 */
export function mirrorFace(face: Face, imageWidth: number): Face {
  const m = (p: Point): Point => ({ x: imageWidth - p.x, y: p.y });
  return {
    box: {
      x: imageWidth - (face.box.x + face.box.width),
      y: face.box.y,
      width: face.box.width,
      height: face.box.height,
    },
    confidence: face.confidence,
    leftEye: m(face.rightEye),
    rightEye: m(face.leftEye),
    nose: m(face.nose),
    mouthLeft: m(face.mouthRight),
    mouthRight: m(face.mouthLeft),
  };
}

/** Scales every coordinate of a face (e.g. when the photo was resized after detection). */
export function scaleFace(face: Face, sx: number, sy: number = sx): Face {
  const s = (p: Point): Point => ({ x: p.x * sx, y: p.y * sy });
  return {
    box: {
      x: face.box.x * sx,
      y: face.box.y * sy,
      width: face.box.width * sx,
      height: face.box.height * sy,
    },
    confidence: face.confidence,
    leftEye: s(face.leftEye),
    rightEye: s(face.rightEye),
    nose: s(face.nose),
    mouthLeft: s(face.mouthLeft),
    mouthRight: s(face.mouthRight),
  };
}
