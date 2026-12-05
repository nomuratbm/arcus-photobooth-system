import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TURNED_FACE_THRESHOLD,
  aggregateRatio,
  checkTurnedFace,
  evaluateFace,
  evaluateFaces,
  isFaceTurned,
  validateTurnedFaceThreshold,
  type Face,
  type FaceEvaluation,
  type Point,
  type TurnedFaceResult,
} from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCORING_DIR = path.resolve(__dirname, '..');

function makeFace(overrides: Partial<Face> = {}): Face {
  return {
    box: { x: 100, y: 100, width: 200, height: 260 },
    confidence: 0.96,
    leftEye: { x: 150, y: 180 },
    rightEye: { x: 250, y: 180 },
    nose: { x: 200, y: 220 }, // midpoint (200, 180) -> offset 40 / eyeDist 100 = 0.40
    mouthLeft: { x: 170, y: 270 },
    mouthRight: { x: 230, y: 270 },
    ...overrides,
  };
}

function rotatePoint(p: Point, origin: Point, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return {
    x: origin.x + dx * cos - dy * sin,
    y: origin.y + dx * sin + dy * cos,
  };
}

function rotateFace(face: Face, origin: Point, degrees: number): Face {
  return {
    ...face,
    leftEye: rotatePoint(face.leftEye, origin, degrees),
    rightEye: rotatePoint(face.rightEye, origin, degrees),
    nose: rotatePoint(face.nose, origin, degrees),
    mouthLeft: rotatePoint(face.mouthLeft, origin, degrees),
    mouthRight: rotatePoint(face.mouthRight, origin, degrees),
  };
}

function translateFace(face: Face, dx: number, dy: number): Face {
  const shift = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  return {
    ...face,
    box: { ...face.box, x: face.box.x + dx, y: face.box.y + dy },
    leftEye: shift(face.leftEye),
    rightEye: shift(face.rightEye),
    nose: shift(face.nose),
    mouthLeft: shift(face.mouthLeft),
    mouthRight: shift(face.mouthRight),
  };
}

describe('checkTurnedFace & Euclidean geometry', () => {
  it('A. calculates eye midpoint, Euclidean eye distance, nose offset, and turned-face ratio', () => {
    const face = makeFace({
      leftEye: { x: 100, y: 200 },
      rightEye: { x: 200, y: 200 },
      nose: { x: 180, y: 240 }, // M=(150, 200), delta=(30, 40) -> noseOffset=50, eyeDist=100 -> 0.50
    });

    const result: TurnedFaceResult = checkTurnedFace(face);

    expect(result.valid).toBe(true);
    expect(result.eyeMidpoint).toEqual({ x: 150, y: 200 });
    expect(result.eyeDistance).toBeCloseTo(100, 12);
    expect(result.noseOffset).toBeCloseTo(50, 12);
    expect(result.turnedFaceRatio).toBeCloseTo(0.5, 12);
    expect(result.isTurnedTooFar).toBe(false);
    expect(result.isUsable).toBe(true);
    expect(result.unusableReason).toBeUndefined();
    expect(result.threshold).toBe(DEFAULT_TURNED_FACE_THRESHOLD);
  });

  it('B. classifies below, equal to, and above the configured threshold', () => {
    const threshold = 0.75;

    // Below threshold: 60 / 100 = 0.60
    const below = makeFace({ nose: { x: 260, y: 180 } });
    const belowRes = checkTurnedFace(below, threshold);
    expect(belowRes.turnedFaceRatio).toBeCloseTo(0.6, 12);
    expect(belowRes.isTurnedTooFar).toBe(false);
    expect(belowRes.isUsable).toBe(true);
    expect(isFaceTurned(below, threshold)).toBe(false);

    // Equal to threshold: 75 / 100 = 0.75 (not exceeding -> usable)
    const equal = makeFace({ nose: { x: 275, y: 180 } });
    const equalRes = checkTurnedFace(equal, threshold);
    expect(equalRes.turnedFaceRatio).toBeCloseTo(0.75, 12);
    expect(equalRes.isTurnedTooFar).toBe(false);
    expect(equalRes.isUsable).toBe(true);
    expect(isFaceTurned(equal, threshold)).toBe(false);

    // Above threshold: hypot(80, 40) / 100 ≈ 0.8944 > 0.75 -> turned & unusable
    const above = makeFace({ nose: { x: 280, y: 220 } });
    const aboveRes = checkTurnedFace(above, threshold);
    expect(aboveRes.turnedFaceRatio).toBeCloseTo(Math.hypot(80, 40) / 100, 12);
    expect(aboveRes.isTurnedTooFar).toBe(true);
    expect(aboveRes.isUsable).toBe(false);
    expect(aboveRes.unusableReason).toBe('face_turned_too_far');
    expect(isFaceTurned(above, threshold)).toBe(true);
  });

  it('C. is strictly invariant to head roll (0, 30, 45, 90, 180 deg) and translation', () => {
    const upright = makeFace({
      leftEye: { x: 150, y: 180 },
      rightEye: { x: 250, y: 180 },
      nose: { x: 220, y: 220 }, // offset = hypot(20, 40) = sqrt(2000), ratio = 0.4472135955
    });
    const turned = makeFace({
      leftEye: { x: 150, y: 180 },
      rightEye: { x: 250, y: 180 },
      nose: { x: 285, y: 220 }, // offset = hypot(85, 40), ratio ≈ 0.9394
    });

    const baselineUpright = checkTurnedFace(upright);
    const baselineTurned = checkTurnedFace(turned);
    const angles = [0, 30, 45, 90, 180, -37, 135];
    const midpoint = { x: 200, y: 180 };
    const worldOrigin = { x: 0, y: 0 };

    for (const angle of angles) {
      for (const origin of [midpoint, worldOrigin]) {
        const rotUpright = checkTurnedFace(rotateFace(upright, origin, angle));
        expect(rotUpright.eyeDistance).toBeCloseTo(baselineUpright.eyeDistance!, 10);
        expect(rotUpright.noseOffset).toBeCloseTo(baselineUpright.noseOffset!, 10);
        expect(rotUpright.turnedFaceRatio).toBeCloseTo(baselineUpright.turnedFaceRatio!, 10);
        expect(rotUpright.isTurnedTooFar).toBe(false);

        const rotTurned = checkTurnedFace(rotateFace(turned, origin, angle));
        expect(rotTurned.eyeDistance).toBeCloseTo(baselineTurned.eyeDistance!, 10);
        expect(rotTurned.noseOffset).toBeCloseTo(baselineTurned.noseOffset!, 10);
        expect(rotTurned.turnedFaceRatio).toBeCloseTo(baselineTurned.turnedFaceRatio!, 10);
        expect(rotTurned.isTurnedTooFar).toBe(true);
      }
    }

    // Translation invariance (including negative pixel space)
    const translated = checkTurnedFace(translateFace(upright, -500, 320));
    expect(translated.eyeDistance).toBeCloseTo(baselineUpright.eyeDistance!, 12);
    expect(translated.noseOffset).toBeCloseTo(baselineUpright.noseOffset!, 12);
    expect(translated.turnedFaceRatio).toBeCloseTo(baselineUpright.turnedFaceRatio!, 12);
  });

  it('D. handles missing landmarks, zero eye distance, non-finite coords, and invalid thresholds safely', () => {
    const missingLeft = { ...makeFace(), leftEye: undefined } as unknown as Face;
    const missingRight = { ...makeFace(), rightEye: undefined } as unknown as Face;
    const missingNose = { ...makeFace(), nose: undefined } as unknown as Face;
    const nanNose = makeFace({ nose: { x: Number.NaN, y: 220 } });
    const infEye = makeFace({ rightEye: { x: Number.POSITIVE_INFINITY, y: 180 } });
    const badBox = { ...makeFace(), box: { x: 0, y: 0, width: -10, height: 100 } };

    for (const bad of [missingLeft, missingRight, missingNose, nanNose, infEye, badBox, null, []]) {
      const res = checkTurnedFace(bad as Face);
      expect(res.valid).toBe(false);
      expect(res.isUsable).toBe(false);
      expect(res.isTurnedTooFar).toBe(false);
      expect(res.turnedFaceRatio).toBeNull();
      expect(res.eyeDistance).toBeNull();
      expect(res.noseOffset).toBeNull();
      expect(res.unusableReason).toBe('invalid_face_geometry');
      expect(isFaceTurned(bad as Face)).toBe(false);
    }

    const zeroEyes = makeFace({
      leftEye: { x: 200, y: 180 },
      rightEye: { x: 200, y: 180 },
    });
    const zeroRes = checkTurnedFace(zeroEyes);
    expect(zeroRes.valid).toBe(false);
    expect(zeroRes.isUsable).toBe(false);
    expect(zeroRes.turnedFaceRatio).toBeNull();
    expect(zeroRes.unusableReason).toBe('zero_eye_distance');

    for (const badThreshold of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, '0.7']) {
      expect(() => validateTurnedFaceThreshold(badThreshold as number)).toThrow(RangeError);
      expect(() => checkTurnedFace(makeFace(), badThreshold as number)).toThrow(RangeError);
    }
  });
});

describe('evaluateFace, evaluateFaces, and aggregateRatio integration', () => {
  it('E & F. evaluates multiple faces independently, marks turned faces unusable, and exposes turnedFace for Isaac hints', () => {
    const usable = makeFace({
      nose: { x: 200, y: 220 }, // turnedFaceRatio = 0.40, smileRatio = 0.60
      mouthLeft: { x: 170, y: 270 },
      mouthRight: { x: 230, y: 270 },
    });
    const turned = makeFace({
      nose: { x: 290, y: 220 }, // turnedFaceRatio ≈ 0.9849 > 0.75, smileRatio = 1.10
      mouthLeft: { x: 145, y: 270 },
      mouthRight: { x: 255, y: 270 },
    });
    const malformed = { ...makeFace(), leftEye: null } as unknown as Face;

    const faces = [usable, turned, malformed];
    const snapshot = structuredClone(faces);

    const evaluations: FaceEvaluation[] = evaluateFaces(faces);
    expect(evaluations).toHaveLength(3);

    expect(evaluations[0]).toMatchObject({
      valid: true,
      isUsable: true,
      smileRatio: 0.6,
      turnedFace: {
        valid: true,
        isTurnedTooFar: false,
        isUsable: true,
      },
    });
    expect(evaluations[0].unusableReason).toBeUndefined();
    expect(evaluations[0].face).toBe(usable);

    expect(evaluations[1]).toMatchObject({
      valid: true,
      isUsable: false,
      unusableReason: 'face_turned_too_far',
      turnedFace: {
        valid: true,
        isTurnedTooFar: true,
        isUsable: false,
        unusableReason: 'face_turned_too_far',
      },
    });
    expect(evaluations[1].smileRatio).toBeCloseTo(1.1, 12);

    expect(evaluations[2]).toMatchObject({
      valid: false,
      isUsable: false,
      smileRatio: null,
      unusableReason: 'invalid_face_geometry',
    });

    // aggregateRatio excludes both the turned face (1.10) and malformed face
    expect(aggregateRatio(faces)).toBeCloseTo(0.6, 12);
    // All turned / invalid -> null
    expect(aggregateRatio([turned, malformed])).toBeNull();
    // Empty input -> [] for evaluateFaces
    expect(evaluateFaces([])).toEqual([]);
    // Original faces never mutated
    expect(faces).toEqual(snapshot);
  });

  it('preserves unrelated usability reasons when face geometry is invalid', () => {
    const zeroEyeButTurnedLooking = makeFace({
      leftEye: { x: 200, y: 180 },
      rightEye: { x: 200, y: 180 },
      nose: { x: 350, y: 180 },
    });
    const res = evaluateFace(zeroEyeButTurnedLooking);
    expect(res.valid).toBe(false);
    expect(res.isUsable).toBe(false);
    expect(res.unusableReason).toBe('zero_eye_distance');
  });

  it('has zero runtime dependencies and no browser, DOM, or AWS imports in turnedFace.ts', () => {
    const content = fs.readFileSync(path.join(SCORING_DIR, 'turnedFace.ts'), 'utf8');
    expect(content).not.toMatch(
      /(@aws-sdk|aws-lambda|\bwindow\b|\bdocument\b|\bnavigator\b|\bfetch\b|process\.env|node:fs|sharp)/
    );
  });
});
