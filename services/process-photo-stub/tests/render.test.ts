import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRenderInput, SessionShot } from "../../../shared/lib/index.js";
import { clearComposeAssetCache } from "../../process-photo/src/compose/assets.js";
import { SESSION_BACKGROUND } from "../../process-photo/src/session-layout.js";
import { photoSlotsForFrame, type Rect } from "../../process-photo/src/compose/slots.js";
import { renderStubSession } from "../src/render.js";

let input: SessionRenderInput;
let frame: Buffer;
let slots: Rect[];
const face = {
  box: { x: 20, y: 20, width: 100, height: 140 }, confidence: 1,
  leftEye: { x: 40, y: 65 }, rightEye: { x: 100, y: 65 }, nose: { x: 70, y: 90 },
  mouthLeft: { x: 35, y: 120 }, mouthRight: { x: 105, y: 120 },
};
beforeAll(async () => {
  // One tall transparent window above an opaque yellow footer: the legacy single-window
  // shape, which photoSlotsForFrame tiles into three equal slots on the 1200x3600 canvas.
  const footer = await sharp({ create: { width: 1200, height: 540, channels: 4, background: "#ffff00" } }).png().toBuffer();
  frame = await sharp({ create: { width: 1200, height: 3600, channels: 4, background: "#00000000" } })
    .composite([{ input: footer, left: 0, top: 3060 }]).png().toBuffer();
  slots = await photoSlotsForFrame(frame);
  const shots = await Promise.all(([['#f00000', 400, 200], ['#00f000', 200, 400], ['#0000f0', 1090, 408]] as const)
    .map(async ([background, width, height], index): Promise<SessionShot> => ({
      index: (index + 1) as 1 | 2 | 3,
      image: await sharp({ create: { width, height, channels: 3, background } }).jpeg({ quality: 95 }).toBuffer(),
      analysis: { width, height, smileRatio: 0.8, faces: [face] },
    })));
  input = { bucket: "photo-test", eventId: "default", verdict: "nice", shots: shots as [SessionShot, SessionShot, SessionShot] };
});
beforeEach(() => clearComposeAssetCache());

function client() {
  const send = vi.fn(async (command: any) => {
    expect(command.constructor.name).toBe("GetObjectCommand");
    return { Body: { transformToByteArray: async () => new Uint8Array(frame) } };
  });
  return { send };
}
function near(actual: number[], expected: number[]) {
  expected.forEach((value, index) => expect(Math.abs(actual[index] - value)).toBeLessThan(10));
}

describe("un-hatted three-capture rendering", () => {
  it.each(["nice", "naughty"] as const)("renders all three backgrounds in order, contains native ratios, and overlays only the stored %s frame", async (verdict) => {
    const s3 = client(); const output = await renderStubSession({ ...input, verdict }, s3);
    expect(await sharp(output).metadata()).toMatchObject({ width: 1200, height: 3600, format: "jpeg", hasAlpha: false });
    expect(s3.send).toHaveBeenCalledTimes(1);
    expect(s3.send.mock.calls[0][0].input).toEqual({ Bucket: input.bucket, Key: `assets/frames/default/${verdict}.png` });
    const { data, info } = await sharp(output).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    const colors = [[240, 0, 0], [0, 240, 0], [0, 0, 240]];
    slots.forEach((slot, i) => near(at(600, slot.top + slot.height / 2), colors[i]));
    // Shot 2 is portrait, so the padding either side of it stays the session background.
    near(at(60, 1530), Object.values(SESSION_BACKGROUND));
    near(at(330, 1530), Object.values(SESSION_BACKGROUND)); near(at(360, 1530), colors[1]);
    near(at(70, 2550), colors[2]); near(at(600, 3300), [255, 255, 0]);
    // This is where the magenta synthetic hat appears in the real renderer test.
    near(at(335, 300), colors[0]);
  });

  it("reuses cached frames but does not cache failed reads", async () => {
    const s3 = client();
    const denied = Object.assign(new Error("Access denied"), { $metadata: { httpStatusCode: 403 } });
    s3.send.mockRejectedValueOnce(denied);
    await expect(renderStubSession(input, s3)).rejects.toBe(denied);
    await renderStubSession(input, s3); await renderStubSession(input, s3);
    expect(s3.send).toHaveBeenCalledTimes(2);
  });

  it("turns missing/empty frames into typed errors but leaves service failures retryable", async () => {
    for (const error of [Object.assign(new Error("private detail"), { name: "NoSuchKey" }),
      Object.assign(new Error("private detail"), { $metadata: { httpStatusCode: 404 } })]) {
      clearComposeAssetCache();
      await expect(renderStubSession(input, { send: vi.fn().mockRejectedValue(error) }))
        .rejects.toMatchObject({ code: "ASSET_MISSING", message: "The required verdict frame is missing" });
    }
    clearComposeAssetCache();
    await expect(renderStubSession(input, { send: vi.fn().mockResolvedValue({ Body: Buffer.alloc(0) }) }))
      .rejects.toMatchObject({ code: "ASSET_MISSING" });
    clearComposeAssetCache(); const failure = new Error("S3 unavailable");
    await expect(renderStubSession(input, { send: vi.fn().mockRejectedValue(failure) })).rejects.toBe(failure);
  });

  it("rejects missing/reordered captures and unsafe events before asset I/O", async () => {
    const s3 = client();
    for (const bad of [{ ...input, shots: input.shots.slice(0, 2) },
      { ...input, shots: [input.shots[1], input.shots[0], input.shots[2]] }, { ...input, eventId: "../other" }]) {
      await expect(renderStubSession(bad as SessionRenderInput, s3)).rejects.toMatchObject({ code: "INVALID_ANALYSIS" });
    }
    expect(s3.send).not.toHaveBeenCalled();
  });

  it("validates the same exact JPEG dimensions and face geometry as the real processor", async () => {
    const shots: [SessionShot, SessionShot, SessionShot] = [...input.shots];
    shots[1] = { ...shots[1], analysis: { ...shots[1].analysis, width: 401 } };
    await expect(renderStubSession({ ...input, shots }, client())).rejects.toMatchObject({ code: "INVALID_ANALYSIS" });
  });
});
