import sharp, { type OverlayOptions } from 'sharp';

export const SESSION_SIZE = Object.freeze({ width: 1200 as const, height: 1600 as const });
export const SESSION_BACKGROUND = Object.freeze({ r: 11, g: 42, b: 30 });
export const SESSION_SLOTS = Object.freeze([
  Object.freeze({ left: 55, top: 83, width: 1090, height: 408 }),
  Object.freeze({ left: 55, top: 516, width: 1090, height: 408 }),
  Object.freeze({ left: 55, top: 949, width: 1090, height: 408 }),
]);

/** Contains each native-aspect capture without cropping, preserving its background. */
export async function composeSessionPhotos(images: readonly [Buffer, Buffer, Buffer]): Promise<Buffer> {
  const overlays: OverlayOptions[] = [];
  for (const [index, slot] of SESSION_SLOTS.entries()) {
    const input = await sharp(images[index])
      .resize(slot.width, slot.height, { fit: 'contain', background: SESSION_BACKGROUND })
      .flatten({ background: SESSION_BACKGROUND })
      .png({ compressionLevel: 1 }).toBuffer();
    overlays.push({ input, left: slot.left, top: slot.top });
  }
  return sharp({ create: { ...SESSION_SIZE, channels: 3, background: SESSION_BACKGROUND } })
    .composite(overlays).png({ compressionLevel: 1 }).toBuffer();
}
