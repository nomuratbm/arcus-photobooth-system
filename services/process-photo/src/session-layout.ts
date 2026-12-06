import sharp, { type OverlayOptions } from 'sharp';
import type { Rect } from './compose/apply-frame.js';
import { ComposeError } from './compose/errors.js';
import { SLOT_COUNT } from './compose/slots.js';

export const SESSION_SIZE = Object.freeze({ width: 1200 as const, height: 3600 as const });
export const SESSION_BACKGROUND = Object.freeze({ r: 11, g: 42, b: 30 });

/**
 * Places each native-aspect capture inside its frame window without cropping,
 * preserving the guest's real background. The slot rectangles come from the
 * frame art itself (see compose/slots.ts), so a re-exported frame moves its
 * photos with it instead of desynchronising from a hardcoded layout.
 */
export async function composeSessionPhotos(
  images: readonly [Buffer, Buffer, Buffer],
  slots: readonly Rect[],
): Promise<Buffer> {
  if (slots.length !== SLOT_COUNT) {
    throw new ComposeError('ASSET_MISSING', `Session layout requires ${SLOT_COUNT} photo slots, got ${slots.length}`);
  }
  const overlays: OverlayOptions[] = [];
  for (const [index, slot] of slots.entries()) {
    const input = await sharp(images[index])
      .resize(slot.width, slot.height, { fit: 'contain', background: SESSION_BACKGROUND })
      .flatten({ background: SESSION_BACKGROUND })
      .png({ compressionLevel: 1 }).toBuffer();
    overlays.push({ input, left: slot.left, top: slot.top });
  }
  return sharp({ create: { ...SESSION_SIZE, channels: 3, background: SESSION_BACKGROUND } })
    .composite(overlays).png({ compressionLevel: 1 }).toBuffer();
}
