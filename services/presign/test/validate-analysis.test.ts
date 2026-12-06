import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_BOX_OVERHANG_RATIO,
  MAX_BOX_SCALE,
  MAX_FACES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  validateAnalysis,
} from "../src/validate-analysis.js";
import { SCORING_CONFIG, verdictFor } from "../../../shared/scoring/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GUEST_SAMPLE_PATH = join(
  __dirname,
  "..",
  "..",
  "process-photo",
  "tests",
  "fixtures",
  "analysis",
  "guest_sample.json",
);

function makeFace(overrides: Record<string, unknown> = {}) {
  return {
    box: { x: 360, y: 262, width: 196, height: 250 },
    confidence: 0.99,
    leftEye: { x: 411, y: 374 },
    rightEye: { x: 493, y: 365 },
    nose: { x: 459, y: 416 },
    mouthLeft: { x: 420, y: 456 },
    mouthRight: { x: 507, y: 446 },
    ...overrides,
  };
}

function makeAnalysis(overrides: Record<string, unknown> = {}) {
  return {
    width: 896,
    height: 1200,
    smileRatio: 1.06,
    faces: [makeFace()],
    ...overrides,
  };
}

describe("validateAnalysis", () => {
  it("accepts a valid 1-face analysis and derives nice verdict", () => {
    const result = validateAnalysis(makeAnalysis());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.verdict).toBe("nice");
      expect(result.analysis.faces).toHaveLength(1);
      expect(result.analysis.width).toBe(896);
      expect(result.analysis.height).toBe(1200);
      expect(result.analysis.smileRatio).toBe(1.06);
    }
  });

  it("validates guest_sample.json and strips non-canonical fields", () => {
    const fixture = JSON.parse(readFileSync(GUEST_SAMPLE_PATH, "utf-8"));
    const enriched = {
      ...fixture,
      extraTop: "drop-me",
      faces: [
        {
          ...fixture.faces[0],
          extraFace: true,
          box: { ...fixture.faces[0].box, extraBox: 123 },
          leftEye: { ...fixture.faces[0].leftEye, z: 99 },
        },
      ],
    };

    const result = validateAnalysis(enriched);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.verdict).toBe("nice");
      expect(Object.keys(result.analysis).sort()).toEqual([
        "faces",
        "height",
        "smileRatio",
        "width",
      ]);
      expect(Object.keys(result.analysis.faces[0]).sort()).toEqual([
        "box",
        "confidence",
        "leftEye",
        "mouthLeft",
        "mouthRight",
        "nose",
        "rightEye",
      ]);
      expect(Object.keys(result.analysis.faces[0].box).sort()).toEqual([
        "height",
        "width",
        "x",
        "y",
      ]);
      expect(Object.keys(result.analysis.faces[0].leftEye).sort()).toEqual([
        "x",
        "y",
      ]);
    }
  });

  it("returns NO_FACE for empty faces array", () => {
    const result = validateAnalysis(makeAnalysis({ faces: [] }));
    expect(result).toEqual({
      ok: false,
      code: "NO_FACE",
      message: "Analysis must contain at least one face",
    });
  });

  it("accepts exactly 20 faces and rejects 21 faces", () => {
    const twenty = validateAnalysis(
      makeAnalysis({
        faces: Array.from({ length: MAX_FACES }, () => makeFace()),
      }),
    );
    expect(twenty.ok).toBe(true);
    if (twenty.ok) {
      expect(twenty.analysis.faces).toHaveLength(MAX_FACES);
    }

    const twentyOne = validateAnalysis(
      makeAnalysis({
        faces: Array.from({ length: MAX_FACES + 1 }, () => makeFace()),
      }),
    );
    expect(twentyOne.ok).toBe(false);
    if (!twentyOne.ok) {
      expect(twentyOne.code).toBe("INVALID_ANALYSIS");
    }
  });

  it("allows slight bounding box overhang on all 4 edges when all 5 landmarks lie inside the image", () => {
    const topLeftOverhang = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            box: { x: -30, y: -25, width: 200, height: 220 },
            leftEye: { x: 10, y: 15 },
            rightEye: { x: 80, y: 15 },
            nose: { x: 45, y: 50 },
            mouthLeft: { x: 20, y: 90 },
            mouthRight: { x: 70, y: 90 },
          }),
        ],
      }),
    );
    expect(topLeftOverhang.ok).toBe(true);

    const bottomRightOverhang = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            box: { x: 750, y: 1050, width: 250, height: 260 },
            leftEye: { x: 800, y: 1100 },
            rightEye: { x: 896, y: 1100 },
            nose: { x: 848, y: 1140 },
            mouthLeft: { x: 810, y: 1200 },
            mouthRight: { x: 880, y: 1200 },
          }),
        ],
      }),
    );
    expect(bottomRightOverhang.ok).toBe(true);

    const allFourEdgesOverhang = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            box: { x: -40, y: -50, width: 896 + 80, height: 1200 + 100 },
          }),
        ],
      }),
    );
    expect(allFourEdgesOverhang.ok).toBe(true);

    const exactBoundaryOverhang = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            box: {
              x: -896 * MAX_BOX_OVERHANG_RATIO,
              y: -1200 * MAX_BOX_OVERHANG_RATIO,
              width: 896 * MAX_BOX_SCALE,
              height: 1200 * MAX_BOX_SCALE,
            },
          }),
        ],
      }),
    );
    expect(exactBoundaryOverhang.ok).toBe(true);
  });

  it("rejects huge, oversized, and excessively overhanging bounding boxes", () => {
    expect(MAX_BOX_SCALE).toBe(1.5);
    expect(MAX_BOX_OVERHANG_RATIO).toBe(0.5);

    const unboundedBoxes = [
      { x: 100, y: 100, width: 1e9, height: 250 },
      { x: 100, y: 100, width: 200, height: 1e9 },
      { x: 0, y: 0, width: 896 * 2, height: 250 },
      { x: 0, y: 0, width: 200, height: 1200 * 2 },
      { x: 0, y: 0, width: 896 * MAX_BOX_SCALE + 1, height: 250 },
      { x: 0, y: 0, width: 200, height: 1200 * MAX_BOX_SCALE + 1 },
      { x: -896, y: 100, width: 1000, height: 250 },
      { x: -896 * MAX_BOX_OVERHANG_RATIO - 1, y: 100, width: 600, height: 250 },
      { x: 100, y: -1200, width: 200, height: 1300 },
      { x: 100, y: -1200 * MAX_BOX_OVERHANG_RATIO - 1, width: 200, height: 800 },
      { x: 800, y: 100, width: 896 * (1 + MAX_BOX_OVERHANG_RATIO) - 800 + 1, height: 250 },
      { x: 100, y: 1100, width: 200, height: 1200 * (1 + MAX_BOX_OVERHANG_RATIO) - 1100 + 1 },
    ];

    for (const box of unboundedBoxes) {
      const result = validateAnalysis(
        makeAnalysis({ faces: [makeFace({ box })] }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_ANALYSIS");
      }
    }
  });

  it("rejects bounding boxes completely off-image or touching only an edge", () => {
    const offImageBoxes = [
      { x: -200, y: 100, width: 200, height: 100 },
      { x: -250, y: 100, width: 200, height: 100 },
      { x: 896, y: 100, width: 200, height: 100 },
      { x: 100, y: -100, width: 100, height: 100 },
      { x: 100, y: 1200, width: 100, height: 100 },
      { x: 100, y: 100, width: 0, height: 100 },
      { x: 100, y: 100, width: 100, height: -5 },
    ];

    for (const box of offImageBoxes) {
      const result = validateAnalysis(
        makeAnalysis({ faces: [makeFace({ box })] }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_ANALYSIS");
      }
    }
  });

  it("rejects out-of-bounds, NaN, and Infinity landmark coordinates", () => {
    const landmarkNames = [
      "leftEye",
      "rightEye",
      "nose",
      "mouthLeft",
      "mouthRight",
    ] as const;
    const badPoints = [
      { x: -0.01, y: 100 },
      { x: 896.01, y: 100 },
      { x: 100, y: -1 },
      { x: 100, y: 1200.5 },
      { x: Number.NaN, y: 100 },
      { x: 100, y: Number.POSITIVE_INFINITY },
      { x: Number.NEGATIVE_INFINITY, y: 100 },
      null,
      "bad",
    ];

    for (const name of landmarkNames) {
      for (const point of badPoints) {
        const result = validateAnalysis(
          makeAnalysis({ faces: [makeFace({ [name]: point })] }),
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe("INVALID_ANALYSIS");
        }
      }
    }
  });

  it("rejects coincident eyes and nonzero eye spacing with unusable pose", () => {
    const coincident = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            leftEye: { x: 400, y: 350 },
            rightEye: { x: 400, y: 350 },
          }),
        ],
      }),
    );
    expect(coincident.ok).toBe(false);
    if (!coincident.ok) {
      expect(coincident.code).toBe("INVALID_ANALYSIS");
    }

    const verticalOffset = validateAnalysis(
      makeAnalysis({
        faces: [
          makeFace({
            leftEye: { x: 400, y: 350 },
            rightEye: { x: 400, y: 351 },
          }),
        ],
      }),
    );
    expect(verticalOffset).toMatchObject({ ok: false, code: "INVALID_ANALYSIS" });
    expect(validateAnalysis(makeAnalysis()).ok).toBe(true);
  });

  it("validates confidence, smileRatio, and image dimensions boundaries", () => {
    expect(
      validateAnalysis(
        makeAnalysis({
          width: 1,
          height: 1,
          smileRatio: 0,
          faces: [
            {
              box: { x: 0, y: 0, width: 1, height: 1 },
              confidence: 0,
              leftEye: { x: 0, y: 0 },
              rightEye: { x: 1, y: 1 },
              nose: { x: 0.5, y: 0.5 },
              mouthLeft: { x: 0, y: 1 },
              mouthRight: { x: 1, y: 1 },
            },
          ],
        }),
      ).ok,
    ).toBe(true);

    expect(
      validateAnalysis(
        makeAnalysis({
          width: MAX_IMAGE_DIMENSION,
          height: 1900,
          smileRatio: 5,
          faces: [makeFace({ confidence: 1 })],
        }),
      ).ok,
    ).toBe(true);

    const invalidCases = [
      makeAnalysis({ width: 0 }),
      makeAnalysis({ width: -10 }),
      makeAnalysis({ width: MAX_IMAGE_DIMENSION + 1 }),
      makeAnalysis({ width: 896.5 }),
      makeAnalysis({ width: Number.NaN }),
      makeAnalysis({ height: 0 }),
      makeAnalysis({ height: MAX_IMAGE_DIMENSION + 1 }),
      makeAnalysis({ height: Number.POSITIVE_INFINITY }),
      makeAnalysis({ smileRatio: -0.001 }),
      makeAnalysis({ smileRatio: 5.001 }),
      makeAnalysis({ smileRatio: Number.NaN }),
      makeAnalysis({ smileRatio: Number.POSITIVE_INFINITY }),
      makeAnalysis({ smileRatio: "1.06" }),
      makeAnalysis({ faces: [makeFace({ confidence: -0.1 })] }),
      makeAnalysis({ faces: [makeFace({ confidence: 1.01 })] }),
      makeAnalysis({ faces: [makeFace({ confidence: Number.NaN })] }),
      makeAnalysis({ faces: "not-an-array" }),
      null,
      [],
      "invalid",
      new Date(),
    ];

    for (const candidate of invalidCases) {
      const result = validateAnalysis(candidate);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_ANALYSIS");
      }
    }
  });

  it("enforces the 32-million-pixel product while retaining independent dimension bounds", () => {
    expect(MAX_IMAGE_PIXELS).toBe(32_000_000);
    expect(validateAnalysis(makeAnalysis({ width: 8000, height: 4000 })).ok).toBe(true);
    expect(validateAnalysis(makeAnalysis({ width: 8001, height: 4000 })))
      .toMatchObject({ ok: false, code: "INVALID_ANALYSIS" });
    expect(validateAnalysis(makeAnalysis({ width: MAX_IMAGE_DIMENSION, height: MAX_IMAGE_DIMENSION })).ok).toBe(false);
    expect(validateAnalysis(makeAnalysis({ width: 1900, height: MAX_IMAGE_DIMENSION })).ok).toBe(true);
  });

  it("requires one pose-usable face without discarding other bounded faces", () => {
    const turned = makeFace({ nose: { x: 890, y: 1100 } });
    expect(validateAnalysis(makeAnalysis({ faces: [turned, turned] })))
      .toMatchObject({ ok: false, code: "INVALID_ANALYSIS" });
    const mixed = validateAnalysis(makeAnalysis({ faces: [turned, makeFace()] }));
    expect(mixed.ok).toBe(true);
    if (mixed.ok) expect(mixed.analysis.faces).toHaveLength(2);
  });

  it("derives nice vs naughty around SCORING_CONFIG.smileThreshold and supports custom verdictFn", () => {
    const threshold = SCORING_CONFIG.smileThreshold;
    const atThreshold = validateAnalysis(makeAnalysis({ smileRatio: threshold }));
    expect(atThreshold.ok && atThreshold.verdict).toBe(verdictFor(threshold));
    expect(atThreshold.ok && atThreshold.verdict).toBe("nice");

    const belowThreshold = validateAnalysis(
      makeAnalysis({ smileRatio: threshold - 0.0001 }),
    );
    expect(belowThreshold.ok && belowThreshold.verdict).toBe(
      verdictFor(threshold - 0.0001),
    );
    expect(belowThreshold.ok && belowThreshold.verdict).toBe("naughty");

    const zeroRatio = validateAnalysis(makeAnalysis({ smileRatio: 0 }));
    expect(zeroRatio.ok && zeroRatio.verdict).toBe(verdictFor(0));
    expect(zeroRatio.ok && zeroRatio.verdict).toBe("naughty");

    const customNull = validateAnalysis(makeAnalysis(), {
      verdictFn: () => null,
    });
    expect(customNull.ok).toBe(false);
    if (!customNull.ok) {
      expect(customNull.code).toBe("INVALID_ANALYSIS");
    }

    const customOverride = validateAnalysis(makeAnalysis({ smileRatio: 0.1 }), {
      verdictFn: () => "nice",
    });
    expect(customOverride.ok && customOverride.verdict).toBe("nice");
  });
});
