import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  applyFrame,
  applyHats,
  clearComposeAssetCache,
  ComposeError,
  FRAME_WINDOW,
  frameKey,
  getComposeAssetCacheSize,
  HAT_KEY,
  isComposeError,
  loadComposeAssets,
  loadFrameAsset,
  loadHatAsset,
  OUTPUT_SIZE,
  type VerdictFrames,
} from '../../src/compose/index.js';
import { HAT_CONFIG, type Face, type Point } from '../../../../shared/hat-math/index.js';

/** Solid blue guest photo (1200×1600). */
async function createBasePhoto(width = 1200, height = 1600): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 60, b: 140 },
    },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
}

/**
 * Transparent 818×671 test hat matching Tom's santa.png dimensions:
 * red dome extending to the bottom brim + bright green marker dot right at the anchor (0.5, 0.86).
 */
async function createTestHat(width = 818, height = 671): Promise<Buffer> {
  const ax = HAT_CONFIG.anchor.x * width;
  const ay = HAT_CONFIG.anchor.y * height;
  const svg = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="20" y="20" width="${width - 40}" height="${height - 20}" rx="40" fill="#d91e2a" />
      <circle cx="${ax}" cy="${ay}" r="32" fill="#00ff00" />
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Transparent verdict frame on the output canvas with an opaque border and
 * bottom verdict panel, leaving FRAME_WINDOW transparent in the middle.
 */
async function createTestFrame(colorHex: string): Promise<Buffer> {
  const { width, height } = OUTPUT_SIZE;
  const w = FRAME_WINDOW;
  const svg = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <path fill="${colorHex}" fill-rule="evenodd"
        d="M0,0 H${width} V${height} H0 Z
           M${w.left},${w.top} V${w.top + w.height} H${w.left + w.width} V${w.top} Z" />
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function makeFace(leftEye: Point, rightEye: Point, boxWidth = 220): Face {
  const mx = (leftEye.x + rightEye.x) / 2;
  const my = (leftEye.y + rightEye.y) / 2;
  const dx = rightEye.x - leftEye.x;
  const dy = rightEye.y - leftEye.y;
  const d = Math.hypot(dx, dy) || 1;
  // Face "down" vector (-u) perpendicular to the eye line, so yaw = 0 even when tilted
  const downX = -dy / d;
  const downY = dx / d;
  const ex = dx / d;
  const ey = dy / d;
  return {
    box: { x: mx - boxWidth / 2, y: my - boxWidth * 0.5, width: boxWidth, height: boxWidth * 1.3 },
    confidence: 0.96,
    leftEye,
    rightEye,
    nose: { x: mx + downX * d * 0.5, y: my + downY * d * 0.5 },
    mouthLeft: { x: mx + downX * d - ex * d * 0.4, y: my + downY * d - ey * d * 0.4 },
    mouthRight: { x: mx + downX * d + ex * d * 0.4, y: my + downY * d + ey * d * 0.4 },
  };
}

async function pixelAt(buf: Buffer, x: number, y: number): Promise<[number, number, number, number]> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ix = Math.max(0, Math.min(info.width - 1, Math.round(x)));
  const iy = Math.max(0, Math.min(info.height - 1, Math.round(y)));
  const offset = (iy * info.width + ix) * 4;
  return [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]];
}

describe('applyHats', () => {
  it('places the hat anchor on the computed brim position for upright and tilted faces', async () => {
    const photo = await createBasePhoto();
    const hat = await createTestHat();

    // Upright face: eyes at (550, 600) and (650, 600), d = 100 -> anchor at (600, 600 - 115) = (600, 485)
    const upright = makeFace({ x: 550, y: 600 }, { x: 650, y: 600 }, 200);
    // Tilted ~21.8 deg face on lower half
    const tilted = makeFace({ x: 550, y: 1100 }, { x: 650, y: 1140 }, 200);

    const out = await applyHats(photo, [upright, tilted], hat);
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(1600);

    // Upright anchor pixel should hit the bright green marker circle (#00ff00)
    const [r1, g1, b1] = await pixelAt(out, 600, 485);
    expect(g1).toBeGreaterThan(200);
    expect(r1).toBeLessThan(60);
    expect(b1).toBeLessThan(60);

    // Tilted anchor: mid=(600,1120), d=hypot(100,40)=107.7, u=(40/d, -100/d)
    // anchor ≈ (600 + 40*1.15, 1120 - 100*1.15) = (646, 1005)
    const [r2, g2, b2] = await pixelAt(out, 646, 1005);
    expect(g2).toBeGreaterThan(200);
    expect(r2).toBeLessThan(60);
    expect(b2).toBeLessThan(60);
  });

  it('clips hats that extend past top, left, right, or bottom edges without failing', async () => {
    const photo = await createBasePhoto();
    const hat = await createTestHat();

    const nearTop = makeFace({ x: 550, y: 110 }, { x: 650, y: 110 }, 220);
    const nearLeft = makeFace({ x: 20, y: 600 }, { x: 110, y: 600 }, 180);
    const nearRight = makeFace({ x: 1090, y: 600 }, { x: 1180, y: 600 }, 180);
    const completelyAbove = makeFace({ x: 550, y: -500 }, { x: 650, y: -500 }, 200);

    const skipped: Array<{ index: number; reason: string }> = [];
    const out = await applyHats(photo, [nearTop, nearLeft, nearRight, completelyAbove], hat, {
      onSkip: (index, reason) => skipped.push({ index, reason }),
    });

    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(1600);
    expect(skipped).toEqual([{ index: 3, reason: 'hat outside the image' }]);

    // Near-top hat (anchor at y = -5, bottom at y ≈ 25) should still paint red pixels at (600, 18)
    const [r, , b] = await pixelAt(out, 600, 18);
    expect(r).toBeGreaterThan(180);
    expect(b).toBeLessThan(80);
  });

  it('auto-orients EXIF-rotated photos before placing hats', async () => {
    // Stored 1600x1200 with EXIF orientation 6 -> displays (and is analysed) as 1200x1600.
    const stored = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: { r: 20, g: 60, b: 140 } },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const hat = await createTestHat();
    const face = makeFace({ x: 550, y: 600 }, { x: 650, y: 600 }, 200);

    const out = await applyHats(stored, [face], hat);
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(1600);
    const [r, g, b] = await pixelAt(out, 600, 485);
    expect(g).toBeGreaterThan(200);
    expect(r).toBeLessThan(60);
    expect(b).toBeLessThan(60);
  });

  it('skips unusable faces and returns the original buffer when no face gets a hat', async () => {
    const photo = await createBasePhoto();
    const hat = await createTestHat();
    const degenerate = makeFace({ x: 400, y: 400 }, { x: 402, y: 400 }, 10);

    const skipped: string[] = [];
    const out = await applyHats(photo, [degenerate], hat, {
      onSkip: (_, reason) => skipped.push(reason),
    });

    expect(out).toBe(photo);
    expect(skipped).toEqual(['unusable face']);
    expect(await applyHats(photo, [], hat)).toBe(photo);
  });
});

describe('applyFrame', () => {
  it('cover-fits to 1200×3600 and overlays the verdict frame on top of hats (canvas mode)', async () => {
    const photo = await createBasePhoto(900, 1200);
    const hat = await createTestHat();
    // Place face near top so the hat reaches into the top border region (y < 83)
    const face = makeFace({ x: 400, y: 140 }, { x: 500, y: 140 }, 200);
    const withHats = await applyHats(photo, [face], hat);

    const frames: VerdictFrames = {
      nice: await createTestFrame('#0b4f2c'),
      naughty: await createTestFrame('#7a1218'),
    };

    const niceOut = await applyFrame(withHats, 'nice', frames);
    const meta = await sharp(niceOut).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(3600);

    // Top border (y = 20) must be the frame's dark green (#0b4f2c), covering the hat underneath
    const [fr, fg, fb] = await pixelAt(niceOut, 600, 20);
    expect(fr).toBeLessThan(30);
    expect(fg).toBeGreaterThan(65);
    expect(fb).toBeLessThan(60);

    // Naughty verdict uses the red frame (#7a1218)
    const naughtyOut = await applyFrame(withHats, 'naughty', frames);
    const [nr, ng] = await pixelAt(naughtyOut, 600, 1500);
    expect(nr).toBeGreaterThan(100);
    expect(ng).toBeLessThan(40);
  });

  it('supports photoFit: "window" so the bottom of the photo stays inside the frame window', async () => {
    // Photo with a bright yellow strip along its bottom 80 px
    const svgPhoto = `
      <svg width="1090" height="1274" xmlns="http://www.w3.org/2000/svg">
        <rect width="1090" height="1194" fill="#143c8c" />
        <rect y="1194" width="1090" height="80" fill="#ffd000" />
      </svg>
    `;
    const photo = await sharp(Buffer.from(svgPhoto)).png().toBuffer();
    const frames: VerdictFrames = { nice: await createTestFrame('#0b4f2c') };

    const out = await applyFrame(photo, 'nice', frames, { photoFit: 'window' });
    // Just inside the bottom of FRAME_WINDOW (y = 83 + 1274 - 20 = 1337), yellow strip is visible!
    const [r, g, b] = await pixelAt(out, 600, 1335);
    expect(r).toBeGreaterThan(220);
    expect(g).toBeGreaterThan(180);
    expect(b).toBeLessThan(40);
  });

  it('throws ComposeError(ASSET_MISSING) when the frame for the verdict is missing', async () => {
    const photo = await createBasePhoto();
    await expect(applyFrame(photo, 'nice', {})).rejects.toMatchObject({
      name: 'ComposeError',
      code: 'ASSET_MISSING',
    });
    try {
      await applyFrame(photo, 'naughty', { nice: await createTestFrame('#0b4f2c') });
      expect.unreachable();
    } catch (err) {
      expect(isComposeError(err)).toBe(true);
      if (isComposeError(err)) expect(err.code).toBe('ASSET_MISSING');
    }
  });
});

describe('compose asset loader & cache', () => {
  beforeEach(() => {
    clearComposeAssetCache();
  });

  it('fetches each asset once and reuses the cached buffer across calls', async () => {
    const hat = await createTestHat(64, 64);
    const nice = await createTestFrame('#0b4f2c');
    const naughty = await createTestFrame('#7a1218');

    const store: Record<string, Buffer> = {
      [HAT_KEY]: hat,
      [frameKey('nice')]: nice,
      [frameKey('naughty')]: naughty,
    };

    const fetcher = vi.fn(async (_bucket: string, key: string) => {
      const found = store[key];
      if (!found) {
        const err = new Error('NoSuchKey');
        err.name = 'NoSuchKey';
        throw err;
      }
      return found;
    });

    const [first, second] = await Promise.all([
      loadComposeAssets('test-bucket', fetcher),
      loadComposeAssets('test-bucket', fetcher),
    ]);
    const thirdHat = await loadHatAsset('test-bucket', fetcher);
    const thirdFrame = await loadFrameAsset('test-bucket', 'nice', fetcher);

    // Frames are not per-event: the key is pinned to the default frame set.
    expect(frameKey('nice')).toBe('assets/frames/default/nice.png');
    expect(frameKey('naughty')).toBe('assets/frames/default/naughty.png');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(getComposeAssetCacheSize()).toBe(3);
    expect(first.hat).toBe(hat);
    expect(second.frames.nice).toBe(nice);
    expect(thirdHat).toBe(hat);
    expect(thirdFrame).toBe(nice);
  });

  it('maps missing S3 keys to ComposeError(ASSET_MISSING) and allows retries after failure', async () => {
    let available = false;
    const hat = await createTestHat(64, 64);

    const fetcher = vi.fn(async () => {
      if (!available) {
        const err = Object.assign(new Error('Not Found'), { name: 'NoSuchKey' });
        throw err;
      }
      return hat;
    });

    await expect(loadHatAsset('test-bucket', fetcher)).rejects.toBeInstanceOf(ComposeError);
    await expect(loadHatAsset('test-bucket', fetcher)).rejects.toMatchObject({
      code: 'ASSET_MISSING',
    });

    available = true;
    const loaded = await loadHatAsset('test-bucket', fetcher);
    expect(loaded).toBe(hat);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
