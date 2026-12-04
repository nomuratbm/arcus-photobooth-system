// AUTO-GENERATED from shared/hat-math — DO NOT EDIT DIRECTLY.
// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.
import type { HatAnchor } from './types.js';

/**
 * Every tunable hat-placement constant lives here.
 * The kiosk live preview and the processing Lambda both read this file, so
 * changing a value changes the preview and the final photo together.
 *
 * Distances are multiples of the (effective) eye distance `d'` so placement
 * does not depend on how close the guest stands. See shared/contracts.md,
 * "Hat placement".
 */
export interface HatConfig {
  /** Hat width = widthPerEyeDistance × d'. */
  widthPerEyeDistance: number;
  /** Brim anchor sits this many d' above the eye midpoint, along the face's up direction. */
  brimOffsetPerEyeDistance: number;
  /**
   * Sideways shift for turned heads. The hat moves toward the BACK of the head
   * (opposite the nose offset) by yawShift × yaw × d'.
   */
  yawShift: number;
  /** |yaw| is clamped to this before the shift is applied. */
  maxYaw: number;
  /**
   * Floor for the eye distance from the face box: d' = max(d, box.width × this).
   * Turned heads foreshorten the eye distance more than the box width, so this
   * keeps the hat from shrinking when the guest looks sideways.
   */
  boxWidthToEyeDistance: number;
  /** Faces with an eye distance below this (pixels) get no hat. */
  minEyeDistancePx: number;
  /** The point of the hat PNG that is placed on the brim anchor. */
  anchor: HatAnchor;
}

export const HAT_CONFIG: Readonly<HatConfig> = Object.freeze({
  widthPerEyeDistance: 2.6,
  brimOffsetPerEyeDistance: 1.15,
  yawShift: 1.5,
  maxYaw: 0.6,
  boxWidthToEyeDistance: 0.42,
  minEyeDistancePx: 8,
  // assets/hats/santa.png (818×671): the white fur band spans roughly
  // y = 480..671, so its centre line is at about 0.86 of the height.
  anchor: Object.freeze({ x: 0.5, y: 0.86 }),
});
