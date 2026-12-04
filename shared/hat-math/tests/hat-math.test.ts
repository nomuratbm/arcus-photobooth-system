import { describe, expect, it } from 'vitest';
import {
  HAT_CONFIG,
  computeHatTransform,
  hatDrawRect,
  hatSize,
  mirrorFace,
  rotatedBounds,
  rotatedTopLeft,
  scaleFace,
  type Face,
  type HatTransform,
  type Point,
} from '../index.js';

/** Upright face: eyes 100 px apart at y=500, eye midpoint (450, 500). */
function uprightFace(): Face {
  return {
    box: { x: 340, y: 400, width: 220, height: 280 }, // 220 × 0.42 = 92.4 < 100
    confidence: 0.95,
    leftEye: { x: 400, y: 500 },
    rightEye: { x: 500, y: 500 },
    nose: { x: 450, y: 550 },
    mouthLeft: { x: 410, y: 600 },
    mouthRight: { x: 490, y: 600 },
  };
}

function rotatePoint(p: Point, c: Point, deg: number): Point {
  const r = (deg * Math.PI) / 180;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return {
    x: c.x + dx * Math.cos(r) - dy * Math.sin(r),
    y: c.y + dx * Math.sin(r) + dy * Math.cos(r),
  };
}

function rotateFace(face: Face, c: Point, deg: number): Face {
  const r = (p: Point) => rotatePoint(p, c, deg);
  return {
    ...face,
    leftEye: r(face.leftEye),
    rightEye: r(face.rightEye),
    nose: r(face.nose),
    mouthLeft: r(face.mouthLeft),
    mouthRight: r(face.mouthRight),
  };
}

const must = (t: HatTransform | null): HatTransform => {
  expect(t).not.toBeNull();
  return t as HatTransform;
};

describe('computeHatTransform', () => {
  it('places the hat above an upright face with no rotation', () => {
    const t = must(computeHatTransform(uprightFace()));
    expect(t.rotationDeg).toBeCloseTo(0, 6);
    expect(t.cx).toBeCloseTo(450, 6);
    expect(t.cy).toBeCloseTo(500 - HAT_CONFIG.brimOffsetPerEyeDistance * 100, 6);
    expect(t.width).toBeCloseTo(HAT_CONFIG.widthPerEyeDistance * 100, 6);
  });

  it.each([20, -20, 45])('follows head roll of %i°', (deg) => {
    const mid = { x: 450, y: 500 };
    const t = must(computeHatTransform(rotateFace(uprightFace(), mid, deg)));
    const upright = must(computeHatTransform(uprightFace()));
    expect(t.rotationDeg).toBeCloseTo(deg, 6);
    expect(t.width).toBeCloseTo(upright.width, 6);
    const expected = rotatePoint({ x: upright.cx, y: upright.cy }, mid, deg);
    expect(t.cx).toBeCloseTo(expected.x, 6);
    expect(t.cy).toBeCloseTo(expected.y, 6);
  });

  it('scales with face size (small and large faces)', () => {
    const base = must(computeHatTransform(uprightFace()));
    for (const k of [0.25, 3]) {
      const t = must(computeHatTransform(scaleFace(uprightFace(), k)));
      expect(t.width).toBeCloseTo(base.width * k, 6);
      expect(t.cx).toBeCloseTo(base.cx * k, 6);
      expect(t.cy).toBeCloseTo(base.cy * k, 6);
      expect(t.rotationDeg).toBeCloseTo(0, 6);
    }
  });

  it('shifts the hat toward the back of the head for turned faces', () => {
    const upright = must(computeHatTransform(uprightFace()));
    const turnedRight = { ...uprightFace(), nose: { x: 470, y: 550 } }; // yaw = +0.2
    const turnedLeft = { ...uprightFace(), nose: { x: 430, y: 550 } }; // yaw = −0.2
    const r = must(computeHatTransform(turnedRight));
    const l = must(computeHatTransform(turnedLeft));
    expect(r.cx).toBeCloseTo(upright.cx - HAT_CONFIG.yawShift * 0.2 * 100, 6);
    expect(l.cx).toBeCloseTo(upright.cx + HAT_CONFIG.yawShift * 0.2 * 100, 6);
    expect(r.cy).toBeCloseTo(upright.cy, 6);
  });

  it('clamps extreme yaw', () => {
    const upright = must(computeHatTransform(uprightFace()));
    const extreme = must(computeHatTransform({ ...uprightFace(), nose: { x: 900, y: 550 } }));
    expect(extreme.cx).toBeCloseTo(upright.cx - HAT_CONFIG.yawShift * HAT_CONFIG.maxYaw * 100, 6);
  });

  it('keeps the hat size when a turned head foreshortens the eye distance', () => {
    // Eyes only 60 px apart but the face box is still 220 px wide.
    const face = { ...uprightFace(), leftEye: { x: 420, y: 500 }, rightEye: { x: 480, y: 500 } };
    const t = must(computeHatTransform(face));
    expect(t.width).toBeCloseTo(HAT_CONFIG.widthPerEyeDistance * 220 * HAT_CONFIG.boxWidthToEyeDistance, 6);
  });

  it('tolerates swapped eyes', () => {
    const f = uprightFace();
    const swapped = { ...f, leftEye: f.rightEye, rightEye: f.leftEye };
    const a = must(computeHatTransform(f));
    const b = must(computeHatTransform(swapped));
    expect(b).toEqual(a);
  });

  it('works for faces near the top edge (anchor may be above the image)', () => {
    const f = scaleFace(uprightFace(), 1);
    const nearTop = {
      ...f,
      leftEye: { x: 400, y: 40 },
      rightEye: { x: 500, y: 40 },
      nose: { x: 450, y: 90 },
    };
    const t = must(computeHatTransform(nearTop));
    expect(t.cy).toBeLessThan(0);
  });

  it('returns null for unusable faces', () => {
    const f = uprightFace();
    expect(computeHatTransform({ ...f, rightEye: { ...f.leftEye } })).toBeNull();
    expect(computeHatTransform({ ...f, rightEye: { x: NaN, y: 500 } })).toBeNull();
    expect(computeHatTransform({ ...f, rightEye: { x: 404, y: 500 } })).toBeNull(); // 4 px < min
    expect(computeHatTransform(undefined as unknown as Face)).toBeNull();
  });

  it('still works without a nose or a box', () => {
    const f = uprightFace() as Partial<Face>;
    delete f.nose;
    delete f.box;
    const t = must(computeHatTransform(f as Face));
    expect(t.cx).toBeCloseTo(450, 6);
  });
});

describe('mirrorFace', () => {
  it('round-trips', () => {
    const f = uprightFace();
    expect(mirrorFace(mirrorFace(f, 1200), 1200)).toEqual(f);
  });

  it('keeps left/right as seen in the mirrored image', () => {
    const m = mirrorFace(uprightFace(), 1200);
    expect(m.leftEye.x).toBeLessThan(m.rightEye.x);
    expect(m.mouthLeft.x).toBeLessThan(m.mouthRight.x);
    expect(m.box.x).toBe(1200 - (340 + 220));
  });

  it('mirrors the hat position and rotation', () => {
    const tilted = rotateFace(uprightFace(), { x: 450, y: 500 }, 15);
    const a = must(computeHatTransform(tilted));
    const b = must(computeHatTransform(mirrorFace({ ...tilted, nose: { x: 470, y: 550 } }, 1200)));
    const c = must(computeHatTransform({ ...tilted, nose: { x: 470, y: 550 } }));
    expect(b.rotationDeg).toBeCloseTo(-c.rotationDeg, 6);
    expect(b.cx).toBeCloseTo(1200 - c.cx, 6);
    expect(b.cy).toBeCloseTo(c.cy, 6);
    expect(a.width).toBeCloseTo(b.width, 6);
  });
});

describe('placement helpers', () => {
  const asset = { width: 818, height: 671 };

  it('hatSize keeps the asset aspect ratio', () => {
    const s = hatSize({ cx: 0, cy: 0, width: 409, rotationRad: 0, rotationDeg: 0 }, asset);
    expect(s.width).toBe(409);
    expect(s.height).toBeCloseTo(335.5, 6);
  });

  it('hatDrawRect puts the anchor at the local origin', () => {
    const r = hatDrawRect({ width: 200, height: 100 }, { x: 0.5, y: 0.86 });
    expect(r.x + 0.5 * r.width).toBeCloseTo(0, 9);
    expect(r.y + 0.86 * r.height).toBeCloseTo(0, 9);
  });

  it('rotatedTopLeft without rotation equals the anchor offset', () => {
    const t: HatTransform = { cx: 300, cy: 200, width: 200, rotationRad: 0, rotationDeg: 0 };
    const p = rotatedTopLeft(t, { width: 200, height: 100 }, { width: 200, height: 100 }, { x: 0.5, y: 0.86 });
    expect(p.x).toBeCloseTo(200, 9);
    expect(p.y).toBeCloseTo(114, 9);
  });

  it('rotatedTopLeft handles a 90° rotation', () => {
    const t: HatTransform = { cx: 300, cy: 200, width: 200, rotationRad: Math.PI / 2, rotationDeg: 90 };
    // Anchor is 36 px below centre; after +90° (clockwise) it is 36 px LEFT of centre.
    // Rotated image is 100×200, centre (50, 100), anchor at (14, 100).
    const p = rotatedTopLeft(t, { width: 200, height: 100 }, { width: 100, height: 200 }, { x: 0.5, y: 0.86 });
    expect(p.x).toBeCloseTo(300 - 14, 9);
    expect(p.y).toBeCloseTo(200 - 100, 9);
  });

  it('rotatedTopLeft maps the anchor exactly onto (cx, cy) for any angle', () => {
    const size = { width: 260, height: 213 };
    const anchor = HAT_CONFIG.anchor;
    for (const deg of [-35, -10, 0, 7, 30, 60]) {
      const rad = (deg * Math.PI) / 180;
      const t: HatTransform = { cx: 512, cy: 300, width: size.width, rotationRad: rad, rotationDeg: deg };
      const rot = rotatedBounds(size, rad);
      const tl = rotatedTopLeft(t, size, rot, anchor);
      // Forward map: hat pixel → rotate about hat centre → place rotated centre.
      const local = { x: anchor.x * size.width - size.width / 2, y: anchor.y * size.height - size.height / 2 };
      const rotated = rotatePoint(local, { x: 0, y: 0 }, deg);
      expect(tl.x + rot.width / 2 + rotated.x).toBeCloseTo(t.cx, 9);
      expect(tl.y + rot.height / 2 + rotated.y).toBeCloseTo(t.cy, 9);
    }
  });

  it('rotatedBounds', () => {
    const b = rotatedBounds({ width: 200, height: 100 }, Math.PI / 2);
    expect(b.width).toBeCloseTo(100, 9);
    expect(b.height).toBeCloseTo(200, 9);
  });
});
