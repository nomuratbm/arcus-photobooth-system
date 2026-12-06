import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  ComposeError,
  FRAME_WINDOW,
  OUTPUT_SIZE,
  applyHats,
  photoSlotsForFrame,
  type ComposeAssets,
  type Verdict,
} from '../src/compose/index.js';
import {
  DEFAULT_JPEG_QUALITY,
  createPipeline,
  encodeFinalJpeg,
  processPhotoPipeline,
  type ApplyFrameFn,
  type ApplyHatsFn,
} from '../src/pipeline.js';
import { ProcessingError, type Face } from '../src/types.js';
import { aggregateRatio, verdictFor } from '../../../shared/scoring/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GUEST_SAMPLE_PATH = path.join(__dirname, 'samples', 'guest_sample.jpg');
const GUEST_ANALYSIS_PATH = path.join(__dirname, 'fixtures', 'analysis', 'guest_sample.json');

function makeFace(overrides: Partial<Face> = {}): Face {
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

async function createTestAssets(): Promise<ComposeAssets> {
  const hatSvg = `
    <svg width="200" height="160" xmlns="http://www.w3.org/2000/svg">
      <polygon points="100,10 185,140 15,140" fill="#d91e2a" />
      <rect x="10" y="130" width="180" height="25" rx="10" fill="#ffffff" />
    </svg>
  `;
  const hat = await sharp(Buffer.from(hatSvg)).png().toBuffer();

  const makeFrame = async (hex: string) => {
    const { width, height } = OUTPUT_SIZE;
    const w = FRAME_WINDOW;
    const svg = `
      <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <path fill="${hex}" fill-rule="evenodd"
          d="M0,0 H${width} V${height} H0 Z
             M${w.left},${w.top} V${w.top + w.height} H${w.left + w.width} V${w.top} Z" />
      </svg>
    `;
    return sharp(Buffer.from(svg)).png().toBuffer();
  };

  const nice = await makeFrame('#0b4f2c');
  const naughty = await makeFrame('#7a1218');

  return {
    hat,
    frames: { nice, naughty },
    slots: await photoSlotsForFrame(nice),
  };
}

describe('pipeline orchestration', () => {
  it('executes loadAssets -> applyHats -> applyFrame -> encodeJpeg in strict order and forwards stage outputs', async () => {
    const events: string[] = [];
    const inputPhoto = await sharp({
      create: { width: 120, height: 160, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();
    const hattedPhoto = await sharp({
      create: { width: 120, height: 160, channels: 3, background: { r: 20, g: 60, b: 40 } },
    })
      .png()
      .toBuffer();
    const framedPhoto = await sharp({
      create: { width: 120, height: 160, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .png()
      .toBuffer();
    const assets = await createTestAssets();
    const faces = [makeFace()];

    const runPipeline = createPipeline({
      loadAssets: async (bucket, eventId) => {
        events.push(`loadAssets:${bucket}/${eventId}`);
        return assets;
      },
      applyHats: async (image, passedFaces, hat) => {
        events.push('applyHats');
        expect(image).toBe(inputPhoto);
        expect(passedFaces).toEqual(faces);
        expect(hat).toBe(assets.hat);
        return hattedPhoto;
      },
      applyFrame: async (image, verdict, frames) => {
        events.push(`applyFrame:${verdict}`);
        expect(image).toBe(hattedPhoto);
        expect(frames).toBe(assets.frames);
        return framedPhoto;
      },
      encodeJpeg: async (image, quality) => {
        events.push(`encodeJpeg:${quality}`);
        expect(image).toBe(framedPhoto);
        return encodeFinalJpeg(image, quality);
      },
    });

    const result = await runPipeline({
      image: inputPhoto,
      faces,
      verdict: 'naughty',
      bucket: 'test-bucket',
      eventId: 'xmas-2026',
    });

    expect(events).toEqual([
      'loadAssets:test-bucket/xmas-2026',
      'applyHats',
      'applyFrame:naughty',
      `encodeJpeg:${DEFAULT_JPEG_QUALITY}`,
    ]);
    expect(result.verdict).toBe('naughty');
    expect(result.width).toBe(120);
    expect(result.height).toBe(160);
    expect(result.outputBytes).toBe(result.jpegBuffer.length);

    // Confirm the JPEG was encoded from framedPhoto (red), not inputPhoto/hattedPhoto
    const meta = await sharp(result.jpegBuffer).metadata();
    expect(meta.format).toBe('jpeg');
    const px = await sharp(result.jpegBuffer).raw().toBuffer();
    expect(px[0]).toBeGreaterThan(170);
    expect(px[1]).toBeLessThan(60);
  });

  it('supports isolated pass-through stubs for applyHats and applyFrame and encodes valid JPEG output', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const assets = await createTestAssets();
    const faces = [makeFace()];

    // Temporary pass-through stub signature matching Member 7's compose interface
    const applyHatsStub: ApplyHatsFn = vi.fn(async (image) => image);
    const applyFrameStub: ApplyFrameFn = vi.fn(async (image) => image);

    const runWithStubs = createPipeline({
      applyHats: applyHatsStub,
      applyFrame: applyFrameStub,
    });

    const result = await runWithStubs({
      image: sampleBuffer,
      faces,
      verdict: 'nice',
      assets,
    });

    expect(applyHatsStub).toHaveBeenCalledTimes(1);
    expect(applyHatsStub).toHaveBeenCalledWith(sampleBuffer, faces, assets.hat);
    expect(applyFrameStub).toHaveBeenCalledTimes(1);
    expect(applyFrameStub).toHaveBeenCalledWith(sampleBuffer, 'nice', assets.frames);

    const meta = await sharp(result.jpegBuffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(896);
    expect(meta.height).toBe(1200);
    expect(result.timings.totalMs).toBeGreaterThanOrEqual(0);
  }, 15000);

  it('runs end-to-end with Member 7 applyHats, applyFrame, and Sharp JPEG encoding on guest_sample.jpg', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const analysis = JSON.parse(fs.readFileSync(GUEST_ANALYSIS_PATH, 'utf8')) as {
      verdict: Verdict;
      faces: Face[];
    };
    const assets = await createTestAssets();

    const result = await processPhotoPipeline({
      image: sampleBuffer,
      faces: analysis.faces,
      verdict: analysis.verdict,
      assets,
    });

    expect(result.verdict).toBe(analysis.verdict);
    expect(result.width).toBe(OUTPUT_SIZE.width);
    expect(result.height).toBe(OUTPUT_SIZE.height);
    expect(result.outputBytes).toBeGreaterThan(0);

    const meta = await sharp(result.jpegBuffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(3600);
  });

  it.each([
    { ratio: 0.6, expected: 'naughty' },
    { ratio: 0.9, expected: 'nice' },
  ] as const)('composes and uploads the $expected verdict from pose-filtered scoring', async ({ ratio, expected }) => {
    const image = fs.readFileSync(GUEST_SAMPLE_PATH);
    const assets = await createTestAssets();
    const usable = makeFace({
      leftEye: { x: 400, y: 374 }, rightEye: { x: 500, y: 374 },
      nose: { x: 450, y: 414 },
      mouthLeft: { x: 450 - ratio * 50, y: 456 },
      mouthRight: { x: 450 + ratio * 50, y: 456 },
    });
    const turned = makeFace({
      box: { x: 560, y: 262, width: 196, height: 250 },
      leftEye: { x: 600, y: 374 }, rightEye: { x: 700, y: 374 },
      nose: { x: 750, y: 414 },
      mouthLeft: { x: 550, y: 456 }, mouthRight: { x: 750, y: 456 },
    });
    const faces = [usable, turned];
    expect(aggregateRatio(faces)).toBeCloseTo(ratio, 12);
    const verdict = verdictFor(aggregateRatio(faces));
    expect(verdict).toBe(expected);
    if (verdict === null) throw new Error('Expected a usable group verdict');

    const hats = vi.fn(applyHats);
    const upload = vi.fn(async (_bucket: string, id: string, _jpeg: Buffer, _verdict: Verdict) => `final/${id}.jpg`);
    const run = createPipeline({ applyHats: hats, writeFinalPhoto: upload });
    const photoId = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';
    const result = await run({ image, faces, verdict, assets, photoId, bucket: 'test-bucket' });

    // Pose filtering affects the verdict, not which guests receive hats.
    expect(hats).toHaveBeenCalledWith(image, faces, assets.hat);
    expect(upload).toHaveBeenCalledExactlyOnceWith('test-bucket', photoId, result.jpegBuffer, expected);
    expect(result.verdict).toBe(expected);
    expect(result.finalKey).toBe(`final/${photoId}.jpg`);
    expect(await sharp(result.jpegBuffer).metadata()).toMatchObject({
      format: 'jpeg', width: 1200, height: 3600,
    });
    const pixel = await sharp(result.jpegBuffer).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    expect(expected === 'nice' ? pixel[1] > pixel[0] : pixel[0] > pixel[1]).toBe(true);

    const unusableVerdict = verdictFor(aggregateRatio([turned]));
    expect(unusableVerdict).toBeNull();
    upload.mockClear();
    await expect(run({
      image, faces: [turned], verdict: unusableVerdict as unknown as Verdict,
      assets, photoId, bucket: 'test-bucket',
    })).rejects.toMatchObject({ code: 'INVALID_ANALYSIS', stage: 'pipeline-validate' });
    expect(upload).not.toHaveBeenCalled();
  }, 15000);

  it('rejects invalid image, missing/empty faces, and missing/invalid verdict before invoking stages', async () => {
    const assets = await createTestAssets();
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const applyHatsSpy = vi.fn(async (image: Buffer) => image);
    const applyFrameSpy = vi.fn(async (image: Buffer) => image);
    const runPipeline = createPipeline({
      applyHats: applyHatsSpy,
      applyFrame: applyFrameSpy,
    });

    await expect(
      runPipeline({
        image: Buffer.alloc(0),
        faces: [makeFace()],
        verdict: 'nice',
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'pipeline-validate',
    });

    await expect(
      runPipeline({
        image: sampleBuffer,
        faces: undefined as unknown as Face[],
        verdict: 'nice',
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
      stage: 'pipeline-validate',
    });

    await expect(
      runPipeline({
        image: sampleBuffer,
        faces: [],
        verdict: 'nice',
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'NO_FACE',
      stage: 'pipeline-validate',
    });

    await expect(
      runPipeline({
        image: sampleBuffer,
        faces: [null as unknown as Face],
        verdict: 'nice',
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
      stage: 'pipeline-validate',
    });

    await expect(
      runPipeline({
        image: sampleBuffer,
        faces: [makeFace()],
        verdict: undefined as unknown as Verdict,
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INVALID_ANALYSIS',
      stage: 'pipeline-validate',
    });

    await expect(
      runPipeline({
        image: sampleBuffer,
        faces: [makeFace()],
        verdict: 'nice',
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'assets',
    });

    expect(applyHatsSpy).not.toHaveBeenCalled();
    expect(applyFrameSpy).not.toHaveBeenCalled();
  });

  it('propagates failures from loadAssets, applyHats, applyFrame, unexpected stub outputs, and JPEG encoding', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const assets = await createTestAssets();
    const faces = [makeFace()];

    // 1. loadAssets throws ComposeError('ASSET_MISSING')
    const missingAssetPipeline = createPipeline({
      loadAssets: vi.fn().mockRejectedValue(
        new ComposeError('ASSET_MISSING', 'Missing santa.png')
      ),
    });
    await expect(
      missingAssetPipeline({
        image: sampleBuffer,
        faces,
        verdict: 'nice',
        bucket: 'b',
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'ASSET_MISSING',
      stage: 'assets',
    });

    // 2. applyHats throws -> applyFrame and encodeJpeg are not called
    const frameNotCalled = vi.fn();
    const encodeNotCalled = vi.fn();
    const failHats = createPipeline({
      applyHats: vi.fn().mockRejectedValue(new Error('hat failure')),
      applyFrame: frameNotCalled,
      encodeJpeg: encodeNotCalled,
    });
    await expect(
      failHats({ image: sampleBuffer, faces, verdict: 'nice', assets })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'applyHats',
    });
    expect(frameNotCalled).not.toHaveBeenCalled();
    expect(encodeNotCalled).not.toHaveBeenCalled();

    // 3. applyFrame throws ComposeError('ASSET_MISSING') -> encodeJpeg is not called
    const failFrame = createPipeline({
      applyHats: vi.fn(async (img: Buffer) => img),
      applyFrame: vi.fn().mockRejectedValue(
        new ComposeError('ASSET_MISSING', 'Missing nice frame')
      ),
      encodeJpeg: encodeNotCalled,
    });
    await expect(
      failFrame({ image: sampleBuffer, faces, verdict: 'nice', assets })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'ASSET_MISSING',
      stage: 'applyFrame',
    });
    expect(encodeNotCalled).not.toHaveBeenCalled();

    // 4. Unexpected empty buffer returned by applyHats or applyFrame
    const emptyHatsOut = createPipeline({
      applyHats: vi.fn(async () => Buffer.alloc(0)),
      applyFrame: frameNotCalled,
    });
    await expect(
      emptyHatsOut({ image: sampleBuffer, faces, verdict: 'nice', assets })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'applyHats',
    });

    const emptyFrameOut = createPipeline({
      applyHats: vi.fn(async (img: Buffer) => img),
      applyFrame: vi.fn(async () => null as unknown as Buffer),
      encodeJpeg: encodeNotCalled,
    });
    await expect(
      emptyFrameOut({ image: sampleBuffer, faces, verdict: 'nice', assets })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'applyFrame',
    });

    // 5. JPEG encoding failure (corrupt image buffer or invalid quality)
    const badEncodeInput = createPipeline({
      applyHats: vi.fn(async () => Buffer.from('not-an-image')),
      applyFrame: vi.fn(async (img: Buffer) => img),
    });
    await expect(
      badEncodeInput({ image: sampleBuffer, faces, verdict: 'nice', assets })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 'encode',
    });

    await expect(encodeFinalJpeg(Buffer.alloc(0))).rejects.toBeInstanceOf(ProcessingError);
    await expect(encodeFinalJpeg(sampleBuffer, 0)).rejects.toMatchObject({
      code: 'INTERNAL',
      stage: 'encode',
    });
    await expect(encodeFinalJpeg(sampleBuffer, 101)).rejects.toMatchObject({
      code: 'INTERNAL',
      stage: 'encode',
    });
  });

  it('uploads the final encoded JPEG with verdict metadata and propagates upload failures', async () => {
    const sampleBuffer = fs.readFileSync(GUEST_SAMPLE_PATH);
    const assets = await createTestAssets();
    const faces = [makeFace()];
    const photoId = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';

    const uploadedCalls: Array<{ bucket: string; photoId: string; bytes: Buffer; verdict: Verdict }> = [];
    const runWithUpload = createPipeline({
      applyHats: vi.fn(async (img: Buffer) => img),
      applyFrame: vi.fn(async (img: Buffer) => img),
      writeFinalPhoto: async (bucket, id, jpegBuffer, verdict) => {
        uploadedCalls.push({ bucket, photoId: id, bytes: jpegBuffer, verdict });
        return `final/${id}.jpg`;
      },
    });

    const result = await runWithUpload({
      image: sampleBuffer,
      faces,
      verdict: 'naughty',
      photoId,
      bucket: 'arcus-bucket',
      assets,
    });

    expect(result.finalKey).toBe(`final/${photoId}.jpg`);
    expect(result.timings.uploadMs).toBeGreaterThanOrEqual(0);
    expect(uploadedCalls).toHaveLength(1);
    expect(uploadedCalls[0].bucket).toBe('arcus-bucket');
    expect(uploadedCalls[0].photoId).toBe(photoId);
    expect(uploadedCalls[0].verdict).toBe('naughty');
    expect(uploadedCalls[0].bytes).toBe(result.jpegBuffer);
    expect((await sharp(uploadedCalls[0].bytes).metadata()).format).toBe('jpeg');

    const failingUpload = createPipeline({
      applyHats: vi.fn(async (img: Buffer) => img),
      applyFrame: vi.fn(async (img: Buffer) => img),
      writeFinalPhoto: vi.fn().mockRejectedValue(
        new ProcessingError('INTERNAL', 'S3 PutObject failed', 's3-upload')
      ),
    });

    await expect(
      failingUpload({
        image: sampleBuffer,
        faces,
        verdict: 'nice',
        photoId,
        bucket: 'arcus-bucket',
        assets,
      })
    ).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-upload',
    });
  });
});
