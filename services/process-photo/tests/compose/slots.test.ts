import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  clearComposeAssetCache,
  detectPhotoWindows,
  HAT_KEY,
  loadComposeAssets,
  OUTPUT_SIZE,
  photoSlotsForFrame,
  scaleRects,
  SLOT_COUNT,
  tileIntoThirds,
  unionSlots,
  frameKey,
  type Rect,
} from '../../src/compose/index.js';

/** Builds an opaque PNG with fully transparent holes punched at each rect. */
async function makeFrame(width: number, height: number, holes: readonly Rect[]): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4, 0xff);
  for (const hole of holes) {
    for (let y = hole.top; y < hole.top + hole.height; y++) {
      for (let x = hole.left; x < hole.left + hole.width; x++) {
        data[(y * width + x) * 4 + 3] = 0;
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** Punches a transparent window, then paints an opaque decoration over its middle. */
async function makeDecoratedFrame(width: number, height: number, box: Rect): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4, 0xff);
  for (let y = box.top; y < box.top + box.height; y++) {
    for (let x = box.left; x < box.left + box.width; x++) {
      data[(y * width + x) * 4 + 3] = 0;
    }
  }
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const radius = box.height * 0.3;
  for (let y = box.top; y < box.top + box.height; y++) {
    for (let x = box.left; x < box.left + box.width; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) data[(y * width + x) * 4 + 3] = 0xff;
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height });

describe('detectPhotoWindows', () => {
  it('returns the large transparent openings in frame space, ordered top to bottom', async () => {
    const bottom = rect(10, 240, 100, 100);
    const top = rect(10, 20, 100, 100);
    const frame = await makeFrame(120, 360, [bottom, top]);
    expect(await detectPhotoWindows(frame)).toEqual([top, bottom]);
  });

  it('ignores transparent specks', async () => {
    const window = rect(10, 20, 100, 100);
    const speck = rect(10, 340, 20, 10); // 200 px, below the 2% area floor
    const frame = await makeFrame(120, 360, [window, speck]);
    expect(await detectPhotoWindows(frame)).toEqual([window]);
  });

  it('reports a window that art overlaps as its full bounding box', async () => {
    // Real frames hang garland and cookies over the photo opening, leaving the
    // transparent region well under a filled rectangle. The window is still the
    // whole box, because the frame is composited on top of the photo.
    const box = rect(10, 20, 100, 100);
    const decorated = await makeDecoratedFrame(120, 360, box);
    expect(await detectPhotoWindows(decorated)).toEqual([box]);
  });

  it('reports no windows for fully opaque art', async () => {
    expect(await detectPhotoWindows(await makeFrame(120, 360, []))).toEqual([]);
  });
});

describe('scaleRects', () => {
  it('maps every axis independently and rounds to whole pixels', () => {
    expect(scaleRects([rect(1, 2, 3, 5)], { width: 10, height: 10 }, { width: 20, height: 30 }))
      .toEqual([rect(2, 6, 6, 15)]);
  });
});

describe('tileIntoThirds', () => {
  it('splits one window into three stacked slots and gives the remainder to the last', () => {
    expect(tileIntoThirds(rect(5, 10, 100, 1000))).toEqual([
      rect(5, 10, 100, 333),
      rect(5, 343, 100, 333),
      rect(5, 676, 100, 334),
    ]);
  });
});

describe('photoSlotsForFrame', () => {
  it('scales the three authored windows of a half-size frame into canvas space', async () => {
    const authored = [rect(30, 60, 540, 450), rect(30, 570, 540, 450), rect(30, 1080, 540, 450)];
    const frame = await makeFrame(600, 1800, authored);
    expect(await photoSlotsForFrame(frame)).toEqual([
      rect(60, 120, 1080, 900),
      rect(60, 1140, 1080, 900),
      rect(60, 2160, 1080, 900),
    ]);
  });

  it('tiles a single legacy window into three equal canvas slots', async () => {
    const frame = await makeFrame(OUTPUT_SIZE.width, OUTPUT_SIZE.height, [rect(0, 0, 1200, 3060)]);
    const slots = await photoSlotsForFrame(frame);
    expect(slots).toHaveLength(SLOT_COUNT);
    expect(slots).toEqual([rect(0, 0, 1200, 1020), rect(0, 1020, 1200, 1020), rect(0, 2040, 1200, 1020)]);
  });

  it.each([0, 2, 4])('rejects a frame exposing %s photo windows as a terminal asset error', async (count) => {
    const holes = Array.from({ length: count }, (_, index) => rect(60, 120 + index * 880, 1080, 700));
    const frame = await makeFrame(OUTPUT_SIZE.width, OUTPUT_SIZE.height, holes);
    await expect(photoSlotsForFrame(frame)).rejects.toMatchObject({ name: 'ComposeError', code: 'ASSET_MISSING' });
  });
});

describe('unionSlots', () => {
  it('grows each slot to cover both frames so no background can bleed through', () => {
    const nice = [rect(159, 844, 874, 624)];
    const naughty = [rect(132, 816, 929, 663)];
    expect(unionSlots(nice, naughty)).toEqual([rect(132, 816, 929, 663)]);
    expect(unionSlots(naughty, nice)).toEqual([rect(132, 816, 929, 663)]);
  });

  it('leaves identical layouts untouched', () => {
    const slots = [rect(60, 120, 1080, 900), rect(60, 1140, 1080, 900)];
    expect(unionSlots(slots, slots)).toEqual(slots);
  });

  it('rejects a verdict pair that exposes a different window count', () => {
    expect(() => unionSlots([rect(0, 0, 10, 10)], [])).toThrow(/different photo window count: 1 vs 0/);
  });
});

describe('loadComposeAssets verdict-pair slots', () => {
  beforeEach(() => clearComposeAssetCache());

  const hatOf = () =>
    sharp({ create: { width: 8, height: 8, channels: 4, background: '#ff00ff' } }).png().toBuffer();

  it('lays photos out on the union of two slightly misaligned verdict frames', async () => {
    const hat = await hatOf();
    const nice = await makeFrame(600, 1800, [rect(30, 60, 540, 450), rect(30, 570, 540, 450), rect(30, 1080, 540, 450)]);
    const naughty = await makeFrame(600, 1800, [rect(20, 50, 560, 470), rect(20, 560, 560, 470), rect(20, 1070, 560, 470)]);
    const store: Record<string, Buffer> = {
      [HAT_KEY]: hat,
      [frameKey('xmas-2026', 'nice')]: nice,
      [frameKey('xmas-2026', 'naughty')]: naughty,
    };
    const fetcher = vi.fn(async (_bucket: string, key: string) => store[key]);

    const assets = await loadComposeAssets('test-bucket', 'xmas-2026', fetcher);
    expect(assets.frames).toEqual({ nice, naughty });
    expect(assets.slots).toEqual([
      rect(40, 100, 1120, 940),
      rect(40, 1120, 1120, 940),
      rect(40, 2140, 1120, 940),
    ]);
  });

  it('rejects a verdict frame that does not expose three photo windows', async () => {
    const hat = await hatOf();
    const nice = await makeFrame(600, 1800, [rect(30, 60, 540, 450), rect(30, 570, 540, 450), rect(30, 1080, 540, 450)]);
    const naughty = await makeFrame(600, 1800, [rect(30, 60, 540, 700), rect(30, 900, 540, 700)]);
    const store: Record<string, Buffer> = {
      [HAT_KEY]: hat,
      [frameKey('xmas-2026', 'nice')]: nice,
      [frameKey('xmas-2026', 'naughty')]: naughty,
    };
    const fetcher = vi.fn(async (_bucket: string, key: string) => store[key]);

    await expect(loadComposeAssets('test-bucket', 'xmas-2026', fetcher))
      .rejects.toMatchObject({ name: 'ComposeError', code: 'ASSET_MISSING' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('returns the shared slots when both verdict frames agree', async () => {
    const hat = await hatOf();
    const holes = [rect(30, 60, 540, 450), rect(30, 570, 540, 450), rect(30, 1080, 540, 450)];
    const nice = await makeFrame(600, 1800, holes);
    const naughty = await makeFrame(600, 1800, holes);
    const store: Record<string, Buffer> = {
      [HAT_KEY]: hat,
      [frameKey('xmas-2026', 'nice')]: nice,
      [frameKey('xmas-2026', 'naughty')]: naughty,
    };
    const fetcher = vi.fn(async (_bucket: string, key: string) => store[key]);

    const assets = await loadComposeAssets('test-bucket', 'xmas-2026', fetcher);
    expect(assets.frames).toEqual({ nice, naughty });
    expect(assets.slots).toEqual(await photoSlotsForFrame(nice));
    expect(assets.slots).toHaveLength(SLOT_COUNT);
  });
});
