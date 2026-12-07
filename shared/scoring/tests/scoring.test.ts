import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  aggregateRatio,
  computeSmileRatio,
  distance2D,
  type Face,
  type SmileLandmarks,
} from '../index.js';
import type { Face as HatMathFace } from '../../hat-math/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCORING_DIR = path.resolve(__dirname, '..');

function makeFace(overrides: Partial<Face> = {}): Face {
  return {
    box: { x: 100, y: 100, width: 200, height: 260 },
    confidence: 0.96,
    leftEye: { x: 150, y: 180 },
    rightEye: { x: 250, y: 180 },
    nose: { x: 200, y: 220 },
    mouthLeft: { x: 170, y: 270 },
    mouthRight: { x: 230, y: 270 },
    ...overrides,
  };
}

/** Builds an upright face whose exact smile ratio equals `targetRatio` (eyeDist = 100). */
function faceWithRatio(targetRatio: number, offsetX = 0): Face {
  const halfMouth = (100 * targetRatio) / 2;
  return makeFace({
    box: { x: 100 + offsetX, y: 100, width: 200, height: 260 },
    leftEye: { x: 150 + offsetX, y: 180 },
    rightEye: { x: 250 + offsetX, y: 180 },
    nose: { x: 200 + offsetX, y: 220 },
    mouthLeft: { x: 200 + offsetX - halfMouth, y: 270 },
    mouthRight: { x: 200 + offsetX + halfMouth, y: 270 },
  });
}

describe('computeSmileRatio', () => {
  it('1. computes normal smile ratio (mouth distance / eye distance)', () => {
    const face = makeFace(); // eyeDist = 100, mouthDist = 60 -> 0.60
    expect(computeSmileRatio(face)).toBeCloseTo(0.6, 12);
  });

  it('2. computes wide mouth ratio', () => {
    const wide = faceWithRatio(1.15);
    expect(computeSmileRatio(wide)).toBeCloseTo(1.15, 12);
  });

  it('3. computes narrow mouth ratio (including 0-width closed point)', () => {
    const narrow = faceWithRatio(0.25);
    expect(computeSmileRatio(narrow)).toBeCloseTo(0.25, 12);

    const zeroMouth = makeFace({
      mouthLeft: { x: 200, y: 270 },
      mouthRight: { x: 200, y: 270 },
    });
    expect(computeSmileRatio(zeroMouth)).toBe(0);
  });

  it('4. computes diagonal mouth distance accurately using Euclidean distance', () => {
    // mouth delta = (30, 40) -> hypot = 50; eyeDist = 100 -> ratio = 0.5
    const face = makeFace({
      mouthLeft: { x: 185, y: 250 },
      mouthRight: { x: 215, y: 290 },
    });
    expect(distance2D(face.mouthLeft, face.mouthRight)).toBeCloseTo(50, 12);
    expect(computeSmileRatio(face)).toBeCloseTo(0.5, 12);
  });

  it('5. computes diagonal eye distance accurately (roll-invariant)', () => {
    // eye delta = (60, 80) -> hypot = 100; mouth delta = (36, 48) -> hypot = 60 -> ratio = 0.6
    const face = makeFace({
      leftEye: { x: 120, y: 140 },
      rightEye: { x: 180, y: 220 },
      mouthLeft: { x: 150, y: 240 },
      mouthRight: { x: 186, y: 288 },
    });
    expect(distance2D(face.leftEye, face.rightEye)).toBeCloseTo(100, 12);
    expect(computeSmileRatio(face)).toBeCloseTo(0.6, 12);
  });

  it('6–9. returns null when leftEye, rightEye, mouthLeft, or mouthRight is missing', () => {
    expect(computeSmileRatio({ ...makeFace(), leftEye: undefined } as unknown as Face)).toBeNull();
    expect(computeSmileRatio({ ...makeFace(), rightEye: undefined } as unknown as Face)).toBeNull();
    expect(computeSmileRatio({ ...makeFace(), mouthLeft: undefined } as unknown as Face)).toBeNull();
    expect(computeSmileRatio({ ...makeFace(), mouthRight: undefined } as unknown as Face)).toBeNull();
  });

  it('10. returns null on zero eye distance', () => {
    const collapsedEyes = makeFace({
      leftEye: { x: 200, y: 180 },
      rightEye: { x: 200, y: 180 },
    });
    expect(computeSmileRatio(collapsedEyes)).toBeNull();
  });

  it('11. returns null on non-finite coordinates', () => {
    const cases: SmileLandmarks[] = [
      makeFace({ leftEye: { x: Number.NaN, y: 180 } }),
      makeFace({ rightEye: { x: 250, y: Number.POSITIVE_INFINITY } }),
      makeFace({ mouthLeft: { x: Number.NEGATIVE_INFINITY, y: 270 } }),
      makeFace({ mouthRight: { x: 230, y: Number.NaN } }),
      makeFace({ nose: { x: Number.NaN, y: 220 } }),
    ];
    for (const badFace of cases) {
      expect(computeSmileRatio(badFace)).toBeNull();
    }
  });

  it('12. returns null on invalid face or landmark structures and negative invalid fields', () => {
    const invalidInputs: unknown[] = [
      null,
      undefined,
      42,
      'face',
      [],
      { ...makeFace(), leftEye: null },
      { ...makeFace(), rightEye: '150,180' },
      { ...makeFace(), mouthLeft: [170, 270] },
      { ...makeFace(), mouthRight: { x: '230', y: 270 } },
      { ...makeFace(), box: null },
      { ...makeFace(), box: { x: 0, y: 0, width: 0, height: 100 } },
      { ...makeFace(), box: { x: 0, y: 0, width: 100, height: -20 } },
      { ...makeFace(), confidence: -0.1 },
      { ...makeFace(), confidence: Number.NaN },
      { ...makeFace(), nose: null },
    ];
    for (const invalid of invalidInputs) {
      expect(computeSmileRatio(invalid as Face)).toBeNull();
    }
  });

  it('13. supports negative pixel coordinates where valid in the 2D coordinate system', () => {
    // Translated edge face: eyeDist = 100, mouthDist = 70 -> ratio = 0.70
    const edgeFace = makeFace({
      box: { x: -40, y: -20, width: 200, height: 260 },
      leftEye: { x: -20, y: 10 },
      rightEye: { x: 80, y: 10 },
      nose: { x: 30, y: 50 },
      mouthLeft: { x: -5, y: 90 },
      mouthRight: { x: 65, y: 90 },
    });
    expect(computeSmileRatio(edgeFace)).toBeCloseTo(0.7, 12);
  });

  it('14. accepts minimal landmark objects and leaves input objects unchanged', () => {
    const minimal: SmileLandmarks = {
      leftEye: { x: 100, y: 100 },
      rightEye: { x: 200, y: 100 },
      mouthLeft: { x: 120, y: 160 },
      mouthRight: { x: 180, y: 160 },
    };
    const face = makeFace();
    const snapshot = structuredClone(face);

    expect(computeSmileRatio(minimal)).toBeCloseTo(0.6, 12);
    expect(computeSmileRatio(face)).toBeCloseTo(0.6, 12);
    expect(face).toEqual(snapshot);
  });

  it('15. prefers valid classifier smileScore in [0, 1] over mouthWidth / eyeDistance', () => {
    const face = { ...makeFace(), smileScore: 0.92 }; // landmark ratio would be 0.60
    expect(computeSmileRatio(face)).toBe(0.92);
    expect(computeSmileRatio({ ...makeFace(), smileScore: 0 })).toBe(0);
    expect(computeSmileRatio({ ...makeFace(), smileScore: 1 })).toBe(1);
  });

  it('16. returns null when smileScore is outside [0, 1], non-finite, or non-numeric', () => {
    const invalidScores: unknown[] = [
      -0.001,
      -1,
      1.001,
      2,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '0.5',
      null,
    ];
    for (const bad of invalidScores) {
      expect(
        computeSmileRatio({ ...makeFace(), smileScore: bad as number }),
      ).toBeNull();
    }
  });

  it('17. still validates face geometry before returning smileScore', () => {
    const collapsedEyes = {
      ...makeFace({
        leftEye: { x: 200, y: 180 },
        rightEye: { x: 200, y: 180 },
      }),
      smileScore: 0.95,
    };
    expect(computeSmileRatio(collapsedEyes)).toBeNull();
  });
});

describe('aggregateRatio', () => {
  it('1. returns the ratio for one usable face', () => {
    expect(aggregateRatio([faceWithRatio(0.72)])).toBeCloseTo(0.72, 12);
  });

  it('2. computes arithmetic mean for two usable faces', () => {
    const faces = [faceWithRatio(0.4), faceWithRatio(0.8, 300)];
    expect(aggregateRatio(faces)).toBeCloseTo(0.6, 12);
  });

  it('3–5. computes exact arithmetic mean across several faces with different ratios', () => {
    const faces = [
      faceWithRatio(0.4, 0),
      faceWithRatio(0.5, 250),
      faceWithRatio(0.6, 500),
    ];
    expect(aggregateRatio(faces)).toBeCloseTo(0.5, 12);
  });

  it('6. excludes invalid faces from both sum and denominator (never treats invalid as zero)', () => {
    const valid1 = faceWithRatio(0.4, 0);
    const valid2 = faceWithRatio(0.6, 250);
    const zeroEyes = makeFace({ leftEye: { x: 10, y: 10 }, rightEye: { x: 10, y: 10 } });
    const missingMouth = { ...makeFace(), mouthRight: undefined } as unknown as Face;
    const nanEye = makeFace({ leftEye: { x: Number.NaN, y: 180 } });

    expect(aggregateRatio([valid1, zeroEyes, missingMouth, valid2, nanEye])).toBeCloseTo(
      0.5,
      12
    );
  });

  it('7. returns null when all faces are invalid', () => {
    const badFaces = [
      makeFace({ leftEye: { x: 50, y: 50 }, rightEye: { x: 50, y: 50 } }),
      { ...makeFace(), mouthLeft: null } as unknown as Face,
      null as unknown as Face,
    ];
    expect(aggregateRatio(badFaces)).toBeNull();
  });

  it('8. returns null for empty arrays and non-array inputs', () => {
    expect(aggregateRatio([])).toBeNull();
    expect(aggregateRatio(null as unknown as Face[])).toBeNull();
    expect(aggregateRatio(undefined as unknown as Face[])).toBeNull();
  });

  it('9. returns null for a single invalid face', () => {
    const bad = makeFace({ rightEye: { x: 150, y: 180 } }); // zero eye distance
    expect(aggregateRatio([bad])).toBeNull();
  });

  it('10 & 11. does not mutate input array or Face objects and is deterministic', () => {
    const faces = [
      faceWithRatio(0.45, 0),
      makeFace({ leftEye: { x: Number.NaN, y: 10 } }),
      faceWithRatio(0.75, 300),
    ];
    const snapshot = structuredClone(faces);

    const first = aggregateRatio(faces);
    const second = aggregateRatio(faces);
    const third = aggregateRatio(faces);

    expect(first).toBeCloseTo(0.6, 12);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(faces).toEqual(snapshot);
  });

  it('12. aggregates classifier smileScore across usable faces and excludes invalid smileScore', () => {
    const happy = { ...faceWithRatio(0.4, 0), smileScore: 0.9 };
    const neutral = { ...faceWithRatio(0.9, 250), smileScore: 0.1 };
    const invalidScore = { ...faceWithRatio(0.8, 500), smileScore: 1.5 };
    expect(aggregateRatio([happy, neutral, invalidScore])).toBeCloseTo(0.5, 12);
  });
});

describe('purity and cross-runtime compatibility', () => {
  it('assigns shared/hat-math Face directly without type adaptation', () => {
    const hatFace: HatMathFace = makeFace();
    expect(computeSmileRatio(hatFace)).toBeCloseTo(0.6, 12);
    expect(aggregateRatio([hatFace])).toBeCloseTo(0.6, 12);
  });

  it('has zero runtime dependencies and no browser, DOM, AWS SDK, or Lambda imports', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(SCORING_DIR, 'package.json'), 'utf8')
    ) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies).toBeUndefined();

    const prodFiles = ['index.ts', 'types.ts', 'computeSmileRatio.ts', 'aggregateRatio.ts'];
    const forbiddenPattern =
      /(@aws-sdk|aws-lambda|\bwindow\b|\bdocument\b|\bnavigator\b|\bfetch\b|node:fs|sharp)/;

    for (const file of prodFiles) {
      const content = fs.readFileSync(path.join(SCORING_DIR, file), 'utf8');
      expect(content).not.toMatch(forbiddenPattern);
    }
  });
});
