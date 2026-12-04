import { createCanvas, loadImage } from '@napi-rs/canvas';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  drawHatsOnImageSpace,
  drawHatsOverlay,
} from '../../../../apps/kiosk/lib/overlay/draw-hats.js';
import {
  HAT_CONFIG,
  mirrorFace,
  type Face,
  type Point,
} from '../../../../shared/hat-math/index.js';
import { applyHats } from '../../src/compose/apply-hats.js';

const W = 1200;
const H = 1600;

/**
 * Asymmetric 818×671 test hat (matching santa.png dimensions):
 * - Red dome + white fur brim
 * - Bright yellow pom-pom on the RIGHT side (catches mirror/flip mismatches)
 * - Bright cyan marker circle centered on HAT_CONFIG.anchor (0.5, 0.86)
 */
async function createMarkerHat(): Promise<Buffer> {
  const width = 818;
  const height = 671;
  const ax = HAT_CONFIG.anchor.x * width;
  const ay = HAT_CONFIG.anchor.y * height;
  const svg = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <path d="M90,520 Q409,20 710,470 Z" fill="#d41e2a" />
      <circle cx="720" cy="430" r="78" fill="#ffe600" />
      <rect x="20" y="485" width="778" height="176" rx="80" fill="#f5efe6" />
      <circle cx="${ax}" cy="${ay}" r="22" fill="#00ffff" />
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function createTransparentPhoto(width = W, height = H): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .png()
    .toBuffer();
}

function makePoseFace(
  leftEye: Point,
  rightEye: Point,
  options: { yawOffsetPx?: number; boxScale?: number } = {},
): Face {
  const mx = (leftEye.x + rightEye.x) / 2;
  const my = (leftEye.y + rightEye.y) / 2;
  const dx = rightEye.x - leftEye.x;
  const dy = rightEye.y - leftEye.y;
  const d = Math.hypot(dx, dy);
  const ex = dx / d;
  const ey = dy / d;
  const downX = -ey;
  const downY = ex;
  const yawPx = options.yawOffsetPx ?? 0;
  const bw = d * (options.boxScale ?? 2.2);

  return {
    box: { x: mx - bw / 2, y: my - bw * 0.55, width: bw, height: bw * 1.3 },
    confidence: 0.99,
    leftEye,
    rightEye,
    nose: {
      x: mx + downX * d * 0.52 + ex * yawPx,
      y: my + downY * d * 0.52 + ey * yawPx,
    },
    mouthLeft: {
      x: mx + downX * d * 0.95 - ex * d * 0.42,
      y: my + downY * d * 0.95 - ey * d * 0.42,
    },
    mouthRight: {
      x: mx + downX * d * 0.95 + ex * d * 0.42,
      y: my + downY * d * 0.95 + ey * d * 0.42,
    },
  };
}

interface MaskStats {
  centroidX: number;
  centroidY: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cyanX: number;
  cyanY: number;
  cyanCount: number;
}

async function measurePaintedHat(pngBuffer: Buffer): Promise<MaskStats> {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let cyanX = 0;
  let cyanY = 0;
  let cyanCount = 0;

  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      if (a > 16) {
        const w = a / 255;
        sumW += w;
        sumX += x * w;
        sumY += y * w;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }

      // Detect bright cyan anchor dot (#00ffff)
      if (a > 200 && r < 40 && g > 215 && b > 215) {
        cyanX += x;
        cyanY += y;
        cyanCount += 1;
      }
    }
  }

  return {
    centroidX: sumX / sumW,
    centroidY: sumY / sumW,
    minX,
    minY,
    maxX,
    maxY,
    cyanX: cyanCount > 0 ? cyanX / cyanCount : NaN,
    cyanY: cyanCount > 0 ? cyanY / cyanCount : NaN,
    cyanCount,
  };
}

describe('Preview-versus-final match test (Canvas overlay vs Sharp applyHats)', () => {
  const cases: Array<{ name: string; face: Face }> = [
    {
      name: 'upright centered face',
      face: makePoseFace({ x: 540, y: 650 }, { x: 660, y: 650 }),
    },
    {
      name: 'clockwise head roll (+18°)',
      face: makePoseFace({ x: 520, y: 640 }, { x: 640, y: 679 }),
    },
    {
      name: 'counter-clockwise head roll (-24°)',
      face: makePoseFace({ x: 530, y: 700 }, { x: 640, y: 651 }),
    },
    {
      name: 'small face in a group',
      face: makePoseFace({ x: 320, y: 820 }, { x: 362, y: 824 }),
    },
    {
      name: 'turned head with yaw shift and box floor',
      face: makePoseFace(
        { x: 565, y: 650 },
        { x: 635, y: 650 },
        { yawOffsetPx: 18, boxScale: 3.1 },
      ),
    },
    {
      name: 'face near top edge (clipped hat)',
      face: makePoseFace({ x: 550, y: 150 }, { x: 650, y: 150 }),
    },
  ];

  it.each(cases)('matches within ≤ 3 px for $name', async ({ face }) => {
    const hatPng = await createMarkerHat();
    const hatCanvasImg = await loadImage(hatPng);
    const blankPhoto = await createTransparentPhoto();

    // 1. Canvas preview path (real drawHatsOnImageSpace from apps/kiosk/lib/overlay)
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    const drawn = drawHatsOnImageSpace(ctx, [face], hatCanvasImg);
    expect(drawn).toBe(1);
    const previewBuffer = canvas.toBuffer('image/png');

    // 2. Sharp Lambda path (real applyHats from services/process-photo/src/compose)
    const finalBuffer = await applyHats(blankPhoto, [face], hatPng);

    const preview = await measurePaintedHat(previewBuffer);
    const final = await measurePaintedHat(finalBuffer);

    expect(Math.abs(preview.centroidX - final.centroidX)).toBeLessThanOrEqual(2);
    expect(Math.abs(preview.centroidY - final.centroidY)).toBeLessThanOrEqual(2);
    expect(Math.abs(preview.minX - final.minX)).toBeLessThanOrEqual(3);
    expect(Math.abs(preview.minY - final.minY)).toBeLessThanOrEqual(3);
    expect(Math.abs(preview.maxX - final.maxX)).toBeLessThanOrEqual(3);
    expect(Math.abs(preview.maxY - final.maxY)).toBeLessThanOrEqual(3);

    if (preview.cyanCount > 0 && final.cyanCount > 0) {
      expect(Math.abs(preview.cyanX - final.cyanX)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(preview.cyanY - final.cyanY)).toBeLessThanOrEqual(1.5);
    }
  });

  it('matches mirrored live camera overlay against mirrored captured still + Sharp', async () => {
    const hatPng = await createMarkerHat();
    const hatCanvasImg = await loadImage(hatPng);
    const blankPhoto = await createTransparentPhoto();

    // Raw unmirrored face from camera detector (tilted + slightly off-center)
    const rawCameraFace = makePoseFace(
      { x: 380, y: 620 },
      { x: 490, y: 645 },
      { yawOffsetPx: -14 },
    );

    // 1. Live kiosk preview: drawHatsOverlay with mirrored: true
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    drawHatsOverlay(ctx, [rawCameraFace], hatCanvasImg, {
      videoWidth: W,
      videoHeight: H,
      cssWidth: W,
      cssHeight: H,
      dpr: 1,
      mirrored: true,
      fit: 'cover',
    });
    const previewBuffer = canvas.toBuffer('image/png');

    // 2. Captured still: captureJpeg mirrors the image, so detection on the still sees mirrorFace
    const capturedFace = mirrorFace(rawCameraFace, W);
    const finalBuffer = await applyHats(blankPhoto, [capturedFace], hatPng);

    const preview = await measurePaintedHat(previewBuffer);
    const final = await measurePaintedHat(finalBuffer);

    // Pom-pom yellow pixels + anchor cyan dot must land on the exact same side and coordinates!
    expect(Math.abs(preview.centroidX - final.centroidX)).toBeLessThanOrEqual(2);
    expect(Math.abs(preview.centroidY - final.centroidY)).toBeLessThanOrEqual(2);
    expect(Math.abs(preview.cyanX - final.cyanX)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(preview.cyanY - final.cyanY)).toBeLessThanOrEqual(1.5);
  });
});
