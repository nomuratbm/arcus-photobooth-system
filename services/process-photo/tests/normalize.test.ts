import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { S3Client } from '@aws-sdk/client-s3';
import {
  ALLOWED_INPUT_FORMATS,
  normalizeRawPhoto,
  readAndNormalizeRawPhoto,
  scaleFaces,
} from '../src/normalize.js';
import { resetS3Client } from '../src/s3.js';
import { ProcessingError, type Face, type FaceAnalysis } from '../src/types.js';

vi.mock('@aws-sdk/client-s3', async () => {
  const actual = await vi.importActual<any>('@aws-sdk/client-s3');
  return {
    ...actual,
    S3Client: vi.fn(),
    GetObjectCommand: vi.fn((args) => ({ ...args, _type: 'GetObjectCommand' })),
    PutObjectCommand: vi.fn((args) => ({ ...args, _type: 'PutObjectCommand' })),
  };
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GUEST_SAMPLE_PATH = path.join(__dirname, 'samples', 'guest_sample.jpg');
const VALID_PHOTO_ID = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';

function makeFace(overrides: Partial<Face> = {}): Face {
  return {
    box: { x: 150, y: 100, width: 200, height: 250 },
    confidence: 0.96,
    leftEye: { x: 210, y: 180 },
    rightEye: { x: 290, y: 180 },
    nose: { x: 250, y: 225 },
    mouthLeft: { x: 215, y: 280 },
    mouthRight: { x: 285, y: 280 },
    ...overrides,
  };
}

function makeAnalysis(width: number, height: number, faces: Face[]): FaceAnalysis {
  return {
    width,
    height,
    smileRatio: 0.875,
    faces,
  };
}

async function createQuadrantJpeg(
  width = 160,
  height = 120,
  orientation?: number
): Promise<Buffer> {
  const halfW = width / 2;
  const halfH = height / 2;
  const svg = `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${halfW}" height="${halfH}" fill="#ff0000"/>
      <rect x="${halfW}" y="0" width="${halfW}" height="${halfH}" fill="#00ff00"/>
      <rect x="0" y="${halfH}" width="${halfW}" height="${halfH}" fill="#0000ff"/>
      <rect x="${halfW}" y="${halfH}" width="${halfW}" height="${halfH}" fill="#ffffff"/>
    </svg>
  `;
  const pipeline = sharp(Buffer.from(svg));
  if (orientation !== undefined) {
    pipeline.withMetadata({ orientation });
  }
  return pipeline.jpeg({ quality: 100 }).toBuffer();
}

type QuadrantColor = 'R' | 'G' | 'B' | 'W';

async function readQuadrantLabels(
  imageBuffer: Buffer
): Promise<{ width: number; height: number; tl: QuadrantColor; tr: QuadrantColor; bl: QuadrantColor; br: QuadrantColor }> {
  const { data, info } = await sharp(imageBuffer)
    .raw()
    .toBuffer({ resolveWithObject: true });

  const classify = (x: number, y: number): QuadrantColor => {
    const offset = (y * info.width + x) * info.channels;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    if (r > 200 && g < 60 && b < 60) return 'R';
    if (g > 200 && r < 60 && b < 60) return 'G';
    if (b > 200 && r < 60 && g < 60) return 'B';
    if (r > 200 && g > 200 && b > 200) return 'W';
    throw new Error(`Unexpected pixel RGB(${r},${g},${b}) at (${x},${y})`);
  };

  return {
    width: info.width,
    height: info.height,
    tl: classify(15, 15),
    tr: classify(info.width - 15, 15),
    bl: classify(15, info.height - 15),
    br: classify(info.width - 15, info.height - 15),
  };
}

describe('normalizeRawPhoto & scaleFaces (Real Sharp)', () => {
  it('supports jpeg, png, and webp formats', () => {
    expect(ALLOWED_INPUT_FORMATS.has('jpeg')).toBe(true);
    expect(ALLOWED_INPUT_FORMATS.has('png')).toBe(true);
    expect(ALLOWED_INPUT_FORMATS.has('webp')).toBe(true);
    expect(ALLOWED_INPUT_FORMATS.has('svg')).toBe(false);
  });

  it('1. preserves landmark coordinates and avoids recompression when dimensions and orientation match', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH); // 896x1200, no EXIF orientation
    const originalFace = makeFace({
      box: { x: 360.125, y: 262.75, width: 196.5, height: 250.25 },
      leftEye: { x: 411.333, y: 374.25 },
      rightEye: { x: 493.666, y: 365.5 },
      nose: { x: 459.1, y: 416.2 },
      mouthLeft: { x: 420.4, y: 456.8 },
      mouthRight: { x: 507.9, y: 446.1 },
    });

    const result = await normalizeRawPhoto(
      sampleBuffer,
      makeAnalysis(896, 1200, [originalFace])
    );

    expect(result.width).toBe(896);
    expect(result.height).toBe(1200);
    expect(result.inputFormat).toBe('jpeg');
    expect(result.orientation).toBeUndefined();
    expect(result.landmarksScaled).toBe(false);
    expect(result.scaleX).toBe(1);
    expect(result.scaleY).toBe(1);
    // Avoids unnecessary recompression: returns the original bytes untouched
    expect(result.buffer).toBe(sampleBuffer);

    // Exact bitwise-identical coordinates, yet deep-cloned so caller data cannot be mutated
    expect(result.faces[0]).toEqual(originalFace);
    expect(result.faces[0]).not.toBe(originalFace);
    expect(result.faces[0].leftEye).not.toBe(originalFace.leftEye);
    result.faces[0].leftEye.x = 0;
    expect(originalFace.leftEye.x).toBe(411.333);
  });

  it('2, 9, 10. scales all facial landmarks and bounding boxes when both width and height differ', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH); // 896x1200
    const face = makeFace({
      box: { x: 100, y: 150, width: 200, height: 250 },
      confidence: 0.98,
      leftEye: { x: 160, y: 230 },
      rightEye: { x: 240, y: 230 },
      nose: { x: 200, y: 275 },
      mouthLeft: { x: 165, y: 330 },
      mouthRight: { x: 235, y: 330 },
    });

    const result = await normalizeRawPhoto(sampleBuffer, makeAnalysis(448, 600, [face]));

    expect(result.width).toBe(896);
    expect(result.height).toBe(1200);
    expect(result.landmarksScaled).toBe(true);
    expect(result.scaleX).toBe(2);
    expect(result.scaleY).toBe(2);
    expect(result.faces[0]).toEqual({
      confidence: 0.98,
      box: { x: 200, y: 300, width: 400, height: 500 },
      leftEye: { x: 320, y: 460 },
      rightEye: { x: 480, y: 460 },
      nose: { x: 400, y: 550 },
      mouthLeft: { x: 330, y: 660 },
      mouthRight: { x: 470, y: 660 },
    });
  });

  it('3. scales only X coordinates and box width when only image width differs', async () => {
    const pngBuffer = await sharp({
      create: { width: 900, height: 800, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .png()
      .toBuffer();

    const original = makeFace({
      box: { x: 100, y: 120, width: 150, height: 200 },
      leftEye: { x: 150, y: 180 },
      rightEye: { x: 210, y: 180 },
      nose: { x: 180, y: 220 },
      mouthLeft: { x: 155, y: 260 },
      mouthRight: { x: 205, y: 260 },
    });

    const result = await normalizeRawPhoto(pngBuffer, makeAnalysis(600, 800, [original]));

    expect(result.landmarksScaled).toBe(true);
    expect(result.scaleX).toBe(1.5);
    expect(result.scaleY).toBe(1);
    expect(result.faces[0]).toEqual({
      confidence: 0.96,
      box: { x: 150, y: 120, width: 225, height: 200 },
      leftEye: { x: 225, y: 180 },
      rightEye: { x: 315, y: 180 },
      nose: { x: 270, y: 220 },
      mouthLeft: { x: 232.5, y: 260 },
      mouthRight: { x: 307.5, y: 260 },
    });
  });

  it('4. scales only Y coordinates and box height when only image height differs', async () => {
    const pngBuffer = await sharp({
      create: { width: 800, height: 1200, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .png()
      .toBuffer();

    const original = makeFace({
      box: { x: 200, y: 100, width: 180, height: 220 },
      leftEye: { x: 250, y: 170 },
      rightEye: { x: 330, y: 170 },
      nose: { x: 290, y: 210 },
      mouthLeft: { x: 260, y: 250 },
      mouthRight: { x: 320, y: 250 },
    });

    const result = await normalizeRawPhoto(pngBuffer, makeAnalysis(800, 600, [original]));

    expect(result.landmarksScaled).toBe(true);
    expect(result.scaleX).toBe(1);
    expect(result.scaleY).toBe(2);
    expect(result.faces[0]).toEqual({
      confidence: 0.96,
      box: { x: 200, y: 200, width: 180, height: 440 },
      leftEye: { x: 250, y: 340 },
      rightEye: { x: 330, y: 340 },
      nose: { x: 290, y: 420 },
      mouthLeft: { x: 260, y: 500 },
      mouthRight: { x: 320, y: 500 },
    });
  });

  it('5. handles normal EXIF orientation (tag 1) without recompression or rotation', async () => {
    const normalInput = await createQuadrantJpeg(160, 120, 1);
    const face = makeFace({
      box: { x: 20, y: 20, width: 40, height: 50 },
      leftEye: { x: 30, y: 40 },
      rightEye: { x: 50, y: 40 },
      nose: { x: 40, y: 50 },
      mouthLeft: { x: 32, y: 60 },
      mouthRight: { x: 48, y: 60 },
    });

    const result = await normalizeRawPhoto(normalInput, makeAnalysis(160, 120, [face]));

    expect(result.orientation).toBe(1);
    expect(result.width).toBe(160);
    expect(result.height).toBe(120);
    expect(result.landmarksScaled).toBe(false);
    expect(result.buffer).toBe(normalInput);

    const quadrants = await readQuadrantLabels(result.buffer);
    expect(quadrants).toEqual({ width: 160, height: 120, tl: 'R', tr: 'G', bl: 'B', br: 'W' });
  });

  it('6. auto-orients EXIF rotations (3, 6, 8), swaps dimensions for 6/8, strips EXIF tag, and avoids double rotation', async () => {
    const cases = [
      { ori: 3, expected: { width: 160, height: 120, tl: 'W', tr: 'B', bl: 'G', br: 'R' } },
      { ori: 6, expected: { width: 120, height: 160, tl: 'B', tr: 'R', bl: 'W', br: 'G' } },
      { ori: 8, expected: { width: 120, height: 160, tl: 'G', tr: 'W', bl: 'R', br: 'B' } },
    ] as const;

    for (const { ori, expected } of cases) {
      const input = await createQuadrantJpeg(160, 120, ori);
      // Analysis is recorded in displayed upright coordinates at 2x resolution
      const analysis = makeAnalysis(expected.width * 2, expected.height * 2, [
        makeFace({
          box: { x: 40, y: 40, width: 80, height: 100 },
          leftEye: { x: 60, y: 80 },
          rightEye: { x: 100, y: 80 },
          nose: { x: 80, y: 100 },
          mouthLeft: { x: 64, y: 120 },
          mouthRight: { x: 96, y: 120 },
        }),
      ]);

      const result = await normalizeRawPhoto(input, analysis);

      expect(result.orientation).toBe(ori);
      expect(result.width).toBe(expected.width);
      expect(result.height).toBe(expected.height);
      expect(result.landmarksScaled).toBe(true);
      expect(result.scaleX).toBe(0.5);
      expect(result.scaleY).toBe(0.5);

      const outMeta = await sharp(result.buffer).metadata();
      expect(outMeta.format).toBe('png');
      expect(outMeta.orientation).toBeUndefined();
      expect(await readQuadrantLabels(result.buffer)).toEqual(expected);

      // Idempotency check: downstream `.rotate()` must not apply orientation a second time
      const reRotated = await sharp(result.buffer).rotate().toBuffer();
      expect(await readQuadrantLabels(reRotated)).toEqual(expected);

      expect(result.faces).toHaveLength(1);
      expect(result.faces[0]).toEqual({
        confidence: 0.96,
        box: { x: 20, y: 20, width: 40, height: 50 },
        leftEye: { x: 30, y: 40 },
        rightEye: { x: 50, y: 40 },
        nose: { x: 40, y: 50 },
        mouthLeft: { x: 32, y: 60 },
        mouthRight: { x: 48, y: 60 },
      });
    }

    // Stored 160x120 EXIF-6 image analyzed at upright 120x160 should NOT scale or rotate landmarks
    const exif6 = await createQuadrantJpeg(160, 120, 6);
    const uprightFace = makeFace({
      box: { x: 20, y: 30, width: 50, height: 60 },
      leftEye: { x: 35, y: 50 },
      rightEye: { x: 55, y: 50 },
      nose: { x: 45, y: 65 },
      mouthLeft: { x: 37, y: 78 },
      mouthRight: { x: 53, y: 78 },
    });
    const matchedAfterRotate = await normalizeRawPhoto(
      exif6,
      makeAnalysis(120, 160, [uprightFace])
    );
    expect(matchedAfterRotate.landmarksScaled).toBe(false);
    expect(matchedAfterRotate.faces[0]).toEqual(uprightFace);
  });

  it('7. auto-orients EXIF mirroring orientations (2, 4, 5, 7) and aligns landmarks to upright pixels', async () => {
    const mirrorCases = [
      { ori: 2, expected: { width: 160, height: 120, tl: 'G', tr: 'R', bl: 'W', br: 'B' } },
      { ori: 4, expected: { width: 160, height: 120, tl: 'B', tr: 'W', bl: 'R', br: 'G' } },
      { ori: 5, expected: { width: 120, height: 160, tl: 'R', tr: 'B', bl: 'G', br: 'W' } },
      { ori: 7, expected: { width: 120, height: 160, tl: 'W', tr: 'G', bl: 'B', br: 'R' } },
    ] as const;

    for (const { ori, expected } of mirrorCases) {
      const input = await createQuadrantJpeg(160, 120, ori);
      const face = makeFace({
        box: { x: 10, y: 15, width: 30, height: 40 },
        leftEye: { x: 18, y: 28 },
        rightEye: { x: 32, y: 28 },
        nose: { x: 25, y: 36 },
        mouthLeft: { x: 20, y: 45 },
        mouthRight: { x: 30, y: 45 },
      });

      const result = await normalizeRawPhoto(
        input,
        makeAnalysis(expected.width, expected.height, [face])
      );

      expect(result.orientation).toBe(ori);
      expect(result.width).toBe(expected.width);
      expect(result.height).toBe(expected.height);
      expect(result.landmarksScaled).toBe(false);
      expect(await readQuadrantLabels(result.buffer)).toEqual(expected);

      // Subsequent `.rotate()` must remain an idempotent no-op
      const reRotated = await sharp(result.buffer).rotate().toBuffer();
      expect(await readQuadrantLabels(reRotated)).toEqual(expected);
      expect(result.faces[0]).toEqual(face);
    }
  });

  it('8. scales multiple faces and preserves unrelated Face properties without mutating inputs', async () => {
    const pngBuffer = await sharp({
      create: { width: 1200, height: 1600, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const face1 = {
      ...makeFace({
        box: { x: 100, y: 200, width: 150, height: 180 },
        leftEye: { x: 140, y: 260 },
        rightEye: { x: 210, y: 260 },
        nose: { x: 175, y: 300 },
        mouthLeft: { x: 145, y: 340 },
        mouthRight: { x: 205, y: 340 },
      }),
      trackId: 'guest-left',
      isTurned: false,
    };
    const face2 = {
      ...makeFace({
        box: { x: -10, y: 220, width: 140, height: 170 },
        leftEye: { x: 25, y: 280 },
        rightEye: { x: 95, y: 280 },
        nose: { x: 60, y: 320 },
        mouthLeft: { x: 30, y: 355 },
        mouthRight: { x: 90, y: 355 },
      }),
      trackId: 'guest-edge',
      isTurned: true,
    };

    const result = await normalizeRawPhoto(pngBuffer, makeAnalysis(600, 800, [face1, face2]));

    expect(result.faces).toHaveLength(2);
    expect(result.faces[0]).toEqual({
      confidence: 0.96,
      trackId: 'guest-left',
      isTurned: false,
      box: { x: 200, y: 400, width: 300, height: 360 },
      leftEye: { x: 280, y: 520 },
      rightEye: { x: 420, y: 520 },
      nose: { x: 350, y: 600 },
      mouthLeft: { x: 290, y: 680 },
      mouthRight: { x: 410, y: 680 },
    });
    expect(result.faces[1]).toEqual({
      confidence: 0.96,
      trackId: 'guest-edge',
      isTurned: true,
      box: { x: -20, y: 440, width: 280, height: 340 },
      leftEye: { x: 50, y: 560 },
      rightEye: { x: 190, y: 560 },
      nose: { x: 120, y: 640 },
      mouthLeft: { x: 60, y: 710 },
      mouthRight: { x: 180, y: 710 },
    });
    // Original objects remain untouched
    expect(face1.box.x).toBe(100);
    expect(face2.leftEye.x).toBe(25);
  });

  it('11. rejects missing or invalid analysis dimensions with INVALID_ANALYSIS', async () => {
    const validJpg = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    await expect(normalizeRawPhoto(validJpg, null as unknown as FaceAnalysis)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
      stage: 'normalize',
    });

    for (const badDim of [
      { w: 0, h: 100 },
      { w: 100, h: 0 },
      { w: -50, h: 100 },
      { w: 100, h: -1 },
      { w: Number.NaN, h: 100 },
      { w: 100, h: Number.POSITIVE_INFINITY },
      { w: undefined as unknown as number, h: 100 },
    ]) {
      await expect(
        normalizeRawPhoto(validJpg, makeAnalysis(badDim.w, badDim.h, [makeFace()]))
      ).rejects.toMatchObject({
        name: 'ProcessingError',
        code: 'INVALID_ANALYSIS',
        stage: 'normalize',
      });
    }

    expect(() => scaleFaces([makeFace()], 100, 100, 0, 100)).toThrow(ProcessingError);
    expect(() => scaleFaces([makeFace()], 100, 100, 100, -10)).toThrow(ProcessingError);
  });

  it('12 & 13. rejects missing landmarks, invalid face structures, and non-finite coordinates', async () => {
    const validJpg = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const invalidFaces: unknown[] = [
      null,
      'not-a-face',
      { ...makeFace(), box: undefined },
      { ...makeFace(), box: { x: 0, y: 0, width: 0, height: 50 } },
      { ...makeFace(), box: { x: 0, y: 0, width: 50, height: -5 } },
      { ...makeFace(), leftEye: undefined },
      { ...makeFace(), rightEye: null },
      { ...makeFace(), nose: { x: Number.NaN, y: 50 } },
      { ...makeFace(), mouthLeft: { x: 50, y: Number.POSITIVE_INFINITY } },
      { ...makeFace(), mouthRight: { x: '50', y: 50 } },
      { ...makeFace(), confidence: -0.1 },
    ];

    for (const badFace of invalidFaces) {
      await expect(
        normalizeRawPhoto(validJpg, makeAnalysis(100, 100, [badFace as Face]))
      ).rejects.toMatchObject({
        name: 'ProcessingError',
        code: 'INVALID_ANALYSIS',
        stage: 'normalize',
      });
    }

    await expect(
      normalizeRawPhoto(validJpg, { width: 100, height: 100, faces: undefined as unknown as Face[] })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
      stage: 'normalize',
    });
  });

  it('15 & 16. rejects empty, corrupted, truncated, and unsupported image buffers', async () => {
    const validAnalysis = makeAnalysis(1200, 1600, [makeFace()]);

    // Empty buffer
    await expect(normalizeRawPhoto(Buffer.alloc(0), validAnalysis)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'normalize',
    });

    // Random corrupted bytes
    await expect(
      normalizeRawPhoto(Buffer.from('not-an-image-at-all-123456'), validAnalysis)
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'normalize',
    });

    // Truncated JPEG
    const fullJpeg = fs.readFileSync(GUEST_SAMPLE_PATH);
    const truncatedJpeg = fullJpeg.subarray(0, Math.floor(fullJpeg.length / 2));
    await expect(normalizeRawPhoto(truncatedJpeg, validAnalysis)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'normalize',
    });

    // Truncated PNG (headers parse via metadata(), pixel stream fails during decode)
    const fullPng = await sharp({
      create: { width: 120, height: 160, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    const truncatedPng = fullPng.subarray(0, Math.floor(fullPng.length / 2));
    await expect(normalizeRawPhoto(truncatedPng, validAnalysis)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'normalize',
    });

    // Unsupported format (SVG)
    const svgBuf = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>'
    );
    await expect(normalizeRawPhoto(svgBuf, validAnalysis)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'normalize',
      message: expect.stringContaining('Unsupported image format: svg'),
    });
  });

  it('accepts WebP images without recompression when upright', async () => {
    const webpBuffer = await sharp({
      create: { width: 300, height: 400, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .webp()
      .toBuffer();

    const result = await normalizeRawPhoto(webpBuffer, makeAnalysis(300, 400, [makeFace()]));
    expect(result.inputFormat).toBe('webp');
    expect(result.width).toBe(300);
    expect(result.height).toBe(400);
    expect(result.landmarksScaled).toBe(false);
    expect(result.buffer).toBe(webpBuffer);

    const zeroFaceResult = await normalizeRawPhoto(webpBuffer, makeAnalysis(300, 400, []));
    expect(zeroFaceResult.faces).toEqual([]);
    expect(zeroFaceResult.landmarksScaled).toBe(false);
  });
});

describe('readAndNormalizeRawPhoto (Mocked S3 + Real Sharp)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetS3Client();
    delete process.env.BUCKET_NAME;
  });

  it('downloads raw/{photoId}.jpg, auto-orients, and scales landmarks cleanly', async () => {
    const orientedInput = await createQuadrantJpeg(160, 120, 6);
    const mockSend = vi.fn().mockResolvedValue({
      Body: {
        transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array(orientedInput)),
      },
    });
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const result = await readAndNormalizeRawPhoto({
      bucket: 'photobooth-bucket',
      photoId: VALID_PHOTO_ID,
      analysis: makeAnalysis(240, 320, [
        makeFace({
          box: { x: 60, y: 80, width: 120, height: 160 },
          leftEye: { x: 96, y: 128 },
          rightEye: { x: 144, y: 128 },
          nose: { x: 120, y: 160 },
          mouthLeft: { x: 100, y: 200 },
          mouthRight: { x: 140, y: 200 },
        }),
      ]),
    });

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'photobooth-bucket',
        Key: `raw/${VALID_PHOTO_ID}.jpg`,
      })
    );
    expect(result.width).toBe(120);
    expect(result.height).toBe(160);
    expect(result.landmarksScaled).toBe(true);
    expect(result.faces[0]).toEqual({
      confidence: 0.96,
      box: { x: 30, y: 40, width: 60, height: 80 },
      leftEye: { x: 48, y: 64 },
      rightEye: { x: 72, y: 64 },
      nose: { x: 60, y: 80 },
      mouthLeft: { x: 50, y: 100 },
      mouthRight: { x: 70, y: 100 },
    });
  });

  it('falls back to BUCKET_NAME from config when bucket option is omitted', async () => {
    process.env.BUCKET_NAME = 'env-configured-bucket';
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const mockSend = vi.fn().mockResolvedValue({
      Body: {
        transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array(sampleBuffer)),
      },
    });
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const result = await readAndNormalizeRawPhoto({
      photoId: VALID_PHOTO_ID,
      analysis: makeAnalysis(896, 1200, [makeFace()]),
    });

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'env-configured-bucket',
        Key: `raw/${VALID_PHOTO_ID}.jpg`,
      })
    );
    expect(result.width).toBe(896);
    expect(result.height).toBe(1200);
  });

  it('14. surfaces s3-download error when S3 object is missing and skips S3 on invalid analysis', async () => {
    const noSuchKeyErr = Object.assign(new Error('NoSuchKey'), {
      name: 'NoSuchKey',
      $metadata: { httpStatusCode: 404 },
    });
    const mockSend = vi.fn().mockRejectedValue(noSuchKeyErr);
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    await expect(
      readAndNormalizeRawPhoto({
        bucket: 'photobooth-bucket',
        photoId: VALID_PHOTO_ID,
        analysis: makeAnalysis(896, 1200, [makeFace()]),
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining(`s3://photobooth-bucket/raw/${VALID_PHOTO_ID}.jpg`),
    });

    mockSend.mockClear();
    await expect(
      readAndNormalizeRawPhoto({
        bucket: '',
        photoId: VALID_PHOTO_ID,
        analysis: makeAnalysis(896, 1200, [makeFace()]),
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
    });
    expect(mockSend).not.toHaveBeenCalled();

    mockSend.mockClear();
    await expect(
      readAndNormalizeRawPhoto({
        bucket: 'photobooth-bucket',
        photoId: VALID_PHOTO_ID,
        analysis: makeAnalysis(0, 1200, [makeFace()]),
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
    });
    expect(mockSend).not.toHaveBeenCalled();
  });
});
