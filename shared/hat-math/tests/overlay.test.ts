import { describe, expect, it, vi } from 'vitest';
import {
  computeDisplayMapping,
  mapHatTransformToDisplay,
  prepareFaceForDisplay,
} from '../../../apps/kiosk/lib/overlay/display-transform.js';
import {
  drawHatsOnImageSpace,
  drawHatsOverlay,
  type CanvasContext2DLike,
} from '../../../apps/kiosk/lib/overlay/draw-hats.js';
import type { Face } from '../index.js';

function sampleFace(): Face {
  return {
    box: { x: 490, y: 260, width: 220, height: 280 },
    confidence: 0.98,
    leftEye: { x: 550, y: 360 },
    rightEye: { x: 650, y: 360 },
    nose: { x: 600, y: 410 },
    mouthLeft: { x: 560, y: 460 },
    mouthRight: { x: 640, y: 460 },
  };
}

function createSpyContext(): CanvasContext2DLike & {
  calls: Array<{ op: string; args: unknown[] }>;
} {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  return {
    calls,
    save: vi.fn(() => calls.push({ op: 'save', args: [] })),
    restore: vi.fn(() => calls.push({ op: 'restore', args: [] })),
    clearRect: vi.fn((...args) => calls.push({ op: 'clearRect', args })),
    setTransform: vi.fn((...args) => calls.push({ op: 'setTransform', args })),
    translate: vi.fn((...args) => calls.push({ op: 'translate', args })),
    rotate: vi.fn((...args) => calls.push({ op: 'rotate', args })),
    drawImage: vi.fn((...args) => calls.push({ op: 'drawImage', args })),
  };
}

describe('computeDisplayMapping', () => {
  it('computes object-cover scale, negative crop offset, and DPR backing store', () => {
    // 1280x720 landscape video cover-fitted into a 600x800 portrait kiosk viewport at dpr=2
    const m = computeDisplayMapping({
      videoWidth: 1280,
      videoHeight: 720,
      cssWidth: 600,
      cssHeight: 800,
      dpr: 2,
      mirrored: true,
      fit: 'cover',
    });
    expect(m).not.toBeNull();
    expect(m!.scale).toBeCloseTo(800 / 720, 6);
    expect(m!.offsetY).toBeCloseTo(0, 6);
    expect(m!.offsetX).toBeCloseTo((600 - 1280 * (800 / 720)) / 2, 6);
    expect(m!.backingWidth).toBe(1200);
    expect(m!.backingHeight).toBe(1600);
  });

  it('mirrors raw face coordinates when mirrored is true and leaves them untouched when false', () => {
    const face = sampleFace();
    const mirroredMap = computeDisplayMapping({
      videoWidth: 1280,
      videoHeight: 720,
      cssWidth: 1280,
      cssHeight: 720,
      mirrored: true,
    })!;
    const pMirrored = prepareFaceForDisplay(face, mirroredMap);
    expect(pMirrored.leftEye.x).toBe(1280 - 650);
    expect(pMirrored.rightEye.x).toBe(1280 - 550);

    const unmirroredMap = computeDisplayMapping({
      videoWidth: 1280,
      videoHeight: 720,
      cssWidth: 1280,
      cssHeight: 720,
      mirrored: false,
    })!;
    expect(prepareFaceForDisplay(face, unmirroredMap)).toBe(face);
  });

  it('returns null when video or container size is zero', () => {
    expect(
      computeDisplayMapping({ videoWidth: 0, videoHeight: 720, cssWidth: 600, cssHeight: 800 }),
    ).toBeNull();
    expect(
      computeDisplayMapping({ videoWidth: 1280, videoHeight: 720, cssWidth: 0, cssHeight: 800 }),
    ).toBeNull();
  });

  it('maps HatTransform anchor and width into display CSS pixels', () => {
    const m = computeDisplayMapping({
      videoWidth: 1200,
      videoHeight: 1600,
      cssWidth: 600,
      cssHeight: 800,
      mirrored: false,
    })!;
    const out = mapHatTransformToDisplay(
      { cx: 600, cy: 400, width: 260, rotationRad: 0.2, rotationDeg: 11.46 },
      m,
    );
    expect(out.cx).toBeCloseTo(300, 6);
    expect(out.cy).toBeCloseTo(200, 6);
    expect(out.width).toBeCloseTo(130, 6);
    expect(out.rotationRad).toBeCloseTo(0.2, 6);
  });
});

describe('drawHatsOverlay & drawHatsOnImageSpace', () => {
  const hatImg = { width: 818, height: 671 };

  it('sets DPR transform, clears CSS bounds, mirrors face, and draws the hat', () => {
    const ctx = createSpyContext();
    const drawn = drawHatsOverlay(ctx, [sampleFace()], hatImg, {
      videoWidth: 1280,
      videoHeight: 720,
      cssWidth: 640,
      cssHeight: 360,
      dpr: 2,
      mirrored: true,
    });
    expect(drawn).toBe(1);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 640, 360);
    // Mirrored eye midpoint x = 1280 - 600 = 680 -> scaled by 0.5 -> 340
    expect(ctx.translate).toHaveBeenCalledWith(340, (360 - 115) * 0.5);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it('draws directly in 1:1 image coordinates via drawHatsOnImageSpace', () => {
    const ctx = createSpyContext();
    const drawn = drawHatsOnImageSpace(ctx, [sampleFace()], hatImg);
    expect(drawn).toBe(1);
    expect(ctx.translate).toHaveBeenCalledWith(600, 360 - 115);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });
});
