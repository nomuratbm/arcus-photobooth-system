import sharp from 'sharp';
import { OUTPUT_SIZE, type Rect } from './apply-frame.js';
import { ComposeError } from './errors.js';

/** Every session frame exposes one photo window per capture. */
export const SLOT_COUNT = 3;

/** Transparent specks smaller than this fraction of the frame are not windows. */
const MIN_WINDOW_AREA = 0.02;

export interface Size {
  width: number;
  height: number;
}

export type { Rect };

/**
 * Finds the photo windows of a frame overlay: the large transparent openings
 * the artwork leaves free, in the frame's own pixel space, ordered top to
 * bottom.
 *
 * Each window is reported as its bounding box, not its exact transparent shape.
 * Decorations deliberately overlap a window's edges (garland, bows, cookies), so
 * the measured Christmas Village art fills only 77-84% of its own bounding box.
 * Shape is therefore not a filter; only size and count are. The frame is
 * composited on top of the photos, so overlapping art still hides the photo
 * edges it was drawn over.
 *
 * Windows are detected as connected transparent components rather than baked
 * constants, so a frame re-export never silently desynchronises from the
 * layout that composites photos into it.
 */
export async function detectPhotoWindows(frame: Buffer): Promise<Rect[]> {
  const { data, info } = await sharp(frame).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const open = new Uint8Array(width * height);
  for (let pixel = 0, channel = 3; pixel < open.length; pixel++, channel += 4) {
    open[pixel] = data[channel] === 0 ? 1 : 0;
  }

  const seen = new Uint8Array(width * height);
  // Each pixel is marked when pushed, so the fill stack can never exceed the
  // pixel count. A typed stack keeps a full-canvas window off the JS heap.
  const stack = new Int32Array(width * height);
  const windows: Rect[] = [];

  for (let start = 0; start < open.length; start++) {
    if (open[start] === 0 || seen[start] === 1) continue;
    let area = 0;
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    let cursor = 0;
    stack[cursor++] = start;
    seen[start] = 1;
    while (cursor > 0) {
      const index = stack[--cursor];
      const x = index % width;
      const y = (index / width) | 0;
      area++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x > 0 && open[index - 1] === 1 && seen[index - 1] === 0) { seen[index - 1] = 1; stack[cursor++] = index - 1; }
      if (x < width - 1 && open[index + 1] === 1 && seen[index + 1] === 0) { seen[index + 1] = 1; stack[cursor++] = index + 1; }
      if (y > 0 && open[index - width] === 1 && seen[index - width] === 0) { seen[index - width] = 1; stack[cursor++] = index - width; }
      if (y < height - 1 && open[index + width] === 1 && seen[index + width] === 0) { seen[index + width] = 1; stack[cursor++] = index + width; }
    }
    if (area < MIN_WINDOW_AREA * width * height) continue;
    windows.push({ left, top, width: right - left + 1, height: bottom - top + 1 });
  }

  return windows.sort((a, b) => a.top - b.top);
}

/** Maps rects from one pixel space into another, axis by axis. */
export function scaleRects(rects: readonly Rect[], from: Size, to: Size): Rect[] {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  return rects.map((rect) => ({
    left: Math.round(rect.left * sx),
    top: Math.round(rect.top * sy),
    width: Math.round(rect.width * sx),
    height: Math.round(rect.height * sy),
  }));
}

/** Splits one window into three equal stacked slots (legacy single-window art). */
export function tileIntoThirds(window: Rect): Rect[] {
  const third = Math.floor(window.height / SLOT_COUNT);
  return Array.from({ length: SLOT_COUNT }, (_, index) => ({
    left: window.left,
    top: window.top + index * third,
    width: window.width,
    height: index === SLOT_COUNT - 1 ? window.height - third * (SLOT_COUNT - 1) : third,
  }));
}

/**
 * The shared photo slots of a verdict pair: the union of both frames' windows,
 * index by index.
 *
 * Hand-authored art never lines up pixel for pixel, so a pair is accepted as
 * long as it exposes the same number of windows. Taking the union means no slot
 * is ever smaller than a frame's own opening, which keeps the dark session
 * background from bleeding through beside a photo; the tighter frame simply
 * covers a few more pixels at the photo's edges, which is what a frame overlay
 * is for.
 * @throws ComposeError('ASSET_MISSING') if the two frames expose a different window count.
 */
export function unionSlots(a: readonly Rect[], b: readonly Rect[]): Rect[] {
  if (a.length !== b.length) {
    throw new ComposeError(
      'ASSET_MISSING',
      `Verdict pair exposes a different photo window count: ${a.length} vs ${b.length}`,
    );
  }
  return a.map((rect, index) => {
    const other = b[index];
    const left = Math.min(rect.left, other.left);
    const top = Math.min(rect.top, other.top);
    const right = Math.max(rect.left + rect.width, other.left + other.width);
    const bottom = Math.max(rect.top + rect.height, other.top + other.height);
    return { left, top, width: right - left, height: bottom - top };
  });
}

/**
 * The three photo slots of a frame, in final-canvas pixel space.
 *
 * Frames are authored with exactly three transparent windows. A legacy frame
 * with a single window is tiled into three equal slots so older event art keeps
 * rendering; anything else is an authoring mistake and fails the session.
 * @throws ComposeError('ASSET_MISSING') if the frame exposes no usable window count.
 */
export async function photoSlotsForFrame(frame: Buffer): Promise<Rect[]> {
  const meta = await sharp(frame).metadata();
  if (!meta.width || !meta.height) {
    throw new ComposeError('ASSET_MISSING', 'Frame has no readable dimensions');
  }
  const windows = scaleRects(await detectPhotoWindows(frame), { width: meta.width, height: meta.height }, OUTPUT_SIZE);
  if (windows.length === SLOT_COUNT) return windows;
  if (windows.length === 1) return tileIntoThirds(windows[0]);
  throw new ComposeError(
    'ASSET_MISSING',
    `Frame must expose exactly ${SLOT_COUNT} transparent photo windows (or one legacy window), found ${windows.length}`,
  );
}
