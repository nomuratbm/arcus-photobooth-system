import { beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { applyFrame, applyHats, ComposeError, loadComposeAssets, clearComposeAssetCache } from '../src/compose/index.js';
import { createSessionPipeline, normalizeSessionShot, validateSessionRawPhoto } from '../src/session-pipeline.js';
import type { SessionPipelineInput } from '../src/session-pipeline.js';
import { SESSION_BACKGROUND, SESSION_SLOTS } from '../src/session-layout.js';
import type { FaceAnalysis, SessionShot } from '../../../shared/lib/index.js';

let input: SessionPipelineInput;
let hat: Buffer;
let nice: Buffer;
let naughty: Buffer;
const face = {
  box: { x: 20, y: 20, width: 100, height: 140 }, confidence: 1,
  leftEye: { x: 40, y: 65 }, rightEye: { x: 100, y: 65 }, nose: { x: 70, y: 90 },
  mouthLeft: { x: 35, y: 120 }, mouthRight: { x: 105, y: 120 },
};
const jpeg = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } }).jpeg({ quality: 95 }).toBuffer();
async function frame(color: string) {
  const footer = await sharp({ create: { width: 1200, height: 180, channels: 4, background: color } }).png().toBuffer();
  return sharp({ create: { width: 1200, height: 1600, channels: 4, background: '#00000000' } })
    .composite([{ input: footer, left: 0, top: 1420 }]).png().toBuffer();
}
async function pixels(buffer: Buffer) {
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, info, at: (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)] };
}
function near(actual: number[], expected: number[]) {
  expected.forEach((value, index) => expect(Math.abs(actual[index] - value)).toBeLessThan(10));
}
beforeAll(async () => {
  hat = await sharp({ create: { width: 80, height: 40, channels: 4, background: '#ff00ff' } }).png().toBuffer();
  [nice, naughty] = await Promise.all([frame('#ffff00'), frame('#00ffff')]);
  const shots = await Promise.all(([['#f00000', 400, 200], ['#00f000', 200, 400], ['#0000f0', 1090, 408]] as const)
    .map(async ([color, width, height], index): Promise<SessionShot> => ({ index: (index + 1) as 1 | 2 | 3,
      image: await jpeg(width, height, color), analysis: { width, height, smileRatio: 0.8, faces: [face] } })));
  input = { bucket: 'test-bucket', eventId: 'default', verdict: 'nice', shots: shots as [SessionShot, SessionShot, SessionShot] };
});
const assets = () => ({ hat, frames: { nice, naughty } });

describe('three-capture 1200x1600 compositor', () => {
  it.each(['nice', 'naughty'] as const)('contains all three native-aspect backgrounds in order with the %s frame', async (verdict) => {
    const run = createSessionPipeline({ loadAssets: async () => assets(), applyHats: async (image) => image });
    const result = await run({ ...input, verdict });
    expect(result).toMatchObject({ width: 1200, height: 1600, verdict });
    const image = await pixels(result.jpegBuffer);
    expect(await sharp(result.jpegBuffer).metadata()).toMatchObject({ format: 'jpeg', width: 1200, height: 1600, hasAlpha: false });
    const colors = [[240, 0, 0], [0, 240, 0], [0, 0, 240]];
    SESSION_SLOTS.forEach((slot, i) => near(image.at(600, slot.top + 300), colors[i]));
    near(image.at(60, 300), Object.values(SESSION_BACKGROUND));
    near(image.at(480, 700), Object.values(SESSION_BACKGROUND));
    near(image.at(510, 700), colors[1]);
    near(image.at(70, 1200), colors[2]);
    near(image.at(600, 1500), verdict === 'nice' ? [255, 255, 0] : [0, 255, 255]);
  });

  it('normalizes and hats each capture before applying one last frame overlay', async () => {
    const order: string[] = [];
    const hats = vi.fn(async (...args: Parameters<typeof applyHats>) => {
      order.push('hat'); return applyHats(...args);
    });
    const frameStage = vi.fn(async (...args: Parameters<typeof applyFrame>) => {
      order.push('frame');
      expect(await sharp(args[0]).metadata()).toMatchObject({ width: 1200, height: 1600 });
      return applyFrame(...args);
    });
    const loadAssets = vi.fn(async () => { order.push('assets'); return assets(); });
    const result = await createSessionPipeline({ loadAssets, applyHats: hats, applyFrame: frameStage })(input);
    expect(order).toEqual(['assets', 'hat', 'hat', 'hat', 'frame']);
    expect(loadAssets).toHaveBeenCalledExactlyOnceWith('test-bucket', 'default');
    expect(frameStage).toHaveBeenCalledTimes(1);
    const image = await pixels(result.jpegBuffer);
    for (const slot of SESSION_SLOTS) {
      let magenta = 0;
      for (let y = slot.top; y < slot.top + slot.height; y++) {
        for (let x = slot.left; x < slot.left + slot.width; x++) {
          const offset = (y * image.info.width + x) * 3;
          if (image.data[offset] > 180 && image.data[offset + 1] < 60 && image.data[offset + 2] > 180) magenta++;
        }
      }
      expect(magenta).toBeGreaterThan(50);
    }
  });

  it('preserves all four photo edges using contain, not cover or distortion', async () => {
    const edge = await sharp({ create: { width: 380, height: 180, channels: 3, background: 'red' } })
      .extend({ top: 10, bottom: 10, left: 10, right: 10, background: 'white' }).jpeg({ quality: 100 }).toBuffer();
    const result = await createSessionPipeline({ loadAssets: async () => assets(), applyHats: async (image) => image })({
      ...input, shots: [{ ...input.shots[0], image: edge }, input.shots[1], input.shots[2]],
    });
    const image = await pixels(result.jpegBuffer);
    // 400x200 contains as 816x408, centered at x=192 within the 1090-wide slot.
    for (const [x, y] of [[200, 280], [1000, 280], [600, 90], [600, 480]]) near(image.at(x, y), [255, 255, 255]);
  });

  it('rejects missing/out-of-order shots and unsafe event IDs before asset reads', async () => {
    const loadAssets = vi.fn(async () => assets());
    const run = createSessionPipeline({ loadAssets });
    for (const candidate of [
      { ...input, shots: [input.shots[0]] },
      { ...input, shots: [input.shots[1], input.shots[0], input.shots[2]] },
      { ...input, eventId: '../other' },
    ]) await expect(run(candidate as SessionPipelineInput)).rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
    expect(loadAssets).not.toHaveBeenCalled();
  });

  it('distinguishes missing assets from retryable permissions or service failures', async () => {
    const missing = createSessionPipeline({ loadAssets: async () => { throw new ComposeError('ASSET_MISSING', 'missing'); } });
    await expect(missing(input)).rejects.toMatchObject({ code: 'ASSET_MISSING' });
    clearComposeAssetCache();
    const denied = Object.assign(new Error('Access denied'), { $metadata: { httpStatusCode: 403 } });
    const getObject = vi.fn(async () => { throw denied; });
    const retry = createSessionPipeline({ loadAssets: (bucket, event) => loadComposeAssets(bucket, event, getObject) });
    await expect(retry(input)).rejects.toBe(denied);
    await expect(retry(input)).rejects.toBe(denied);
    expect(getObject).toHaveBeenCalledTimes(6);
    clearComposeAssetCache();
  });
});

describe('bounded JPEG and coordinate validation', () => {
  it('rejects empty, malformed, non-JPEG, mismatched, oversized, and unusable inputs', async () => {
    const analysis = input.shots[0].analysis;
    const png = await sharp(input.shots[0].image).png().toBuffer();
    for (const image of [Buffer.alloc(0), Buffer.from('bad'), png]) {
      await expect(validateSessionRawPhoto(image, analysis)).rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
    }
    for (const value of [
      { ...analysis, width: 401 }, { ...analysis, width: 8001, height: 4000 },
      { ...analysis, faces: [{ ...face, nose: { x: 390, y: 190 } }] },
    ]) await expect(validateSessionRawPhoto(input.shots[0].image, value)).rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
    await expect(validateSessionRawPhoto(input.shots[0].image, { ...analysis, faces: [] }))
      .rejects.toMatchObject({ code: 'NO_FACE' });
  });

  it('accepts exact upright JPEG coordinates and retains existing EXIF normalization', async () => {
    const image = await sharp(input.shots[0].image).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const analysis: FaceAnalysis = { ...input.shots[0].analysis, width: 200, height: 400 };
    const result = await normalizeSessionShot(image, analysis);
    expect(result).toMatchObject({ width: 200, height: 400, landmarksScaled: false, faces: analysis.faces });
    expect((await sharp(result.buffer).metadata()).orientation).toBeUndefined();
  });

  it('rejects an incomplete JPEG bitstream during normalization', async () => {
    const truncated = input.shots[0].image.subarray(0, Math.floor(input.shots[0].image.length * 0.8));
    await expect(normalizeSessionShot(truncated, input.shots[0].analysis)).rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
  });
});
