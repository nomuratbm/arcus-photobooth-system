import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { GoneException } from "@aws-sdk/client-apigatewaymanagementapi";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { S3Event } from "aws-lambda";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { serverOnlyModule } = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  // Resolve from the kiosk importer; this service has no hoisted kiosk dependencies.
  const fromKiosk = createRequire(new URL("../../../apps/kiosk/package.json", import.meta.url));
  return { serverOnlyModule: fromKiosk.resolve("server-only") };
});
vi.mock(serverOnlyModule, () => ({}));

import { extractVerdictFromMetadata } from "../../../apps/kiosk/app/print/_lib/photos.js";
import {
  canonicalAnalysisHash, createSessionStore, LeaseLostError, TerminalInputError,
  type FaceAnalysis, type SessionStore, type ThreeShotSessionItem, type Verdict,
} from "../../../shared/lib/index.js";
import { clearComposeAssetCache } from "../../process-photo/src/compose/assets.js";
import { DEFAULT_STUB_DELAY_MS, FINAL_CACHE_CONTROL, handler, parseStubDelayMs, type StubHandlerDeps } from "../src/index.js";

const TABLE_NAME = "stub-sessions-test";
const WS_ENDPOINT = "wss://abc123.execute-api.ap-southeast-1.amazonaws.com/dev";
const BUCKET = "photo-test";
const PHOTO_ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const NOW_MS = 1_700_000_000_500;
const SAMPLE_ANALYSIS: FaceAnalysis = {
  width: 400, height: 200, smileRatio: 1.06,
  faces: [{ box: { x: 20, y: 20, width: 100, height: 140 }, confidence: 1,
    leftEye: { x: 40, y: 65 }, rightEye: { x: 100, y: 65 }, nose: { x: 70, y: 90 },
    mouthLeft: { x: 35, y: 120 }, mouthRight: { x: 105, y: 120 } }],
};
let server: Server;
let rawClient: DynamoDBClient;
let ddb: DynamoDBDocumentClient;
let store: SessionStore;
let now: number;
let images: Buffer[];
let frame: Buffer;

function initial(verdict: Verdict = "nice"): ThreeShotSessionItem {
  const shot = (ratio: number) => {
    const analysis = { ...SAMPLE_ANALYSIS, smileRatio: ratio };
    return { analysis, analysisHash: canonicalAnalysisHash(analysis) };
  };
  return {
    schemaVersion: 2, photoId: PHOTO_ID, eventId: "default", connectionId: "conn-123",
    status: "connected", ttl: Math.floor(NOW_MS / 1000) + 3600,
    shots: { "1": shot(0.2), "2": shot(0.8), "3": shot(1.4) },
    smileRatio: (0.2 + 0.8 + 1.4) / 3, verdict,
  };
}
async function put(item: object = initial()) {
  await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
}
function createS3Event(key: string, bucket = BUCKET): S3Event {
  return { Records: [{ eventSource: "aws:s3", eventName: "ObjectCreated:Put",
    s3: { bucket: { name: bucket }, object: { key } } }] } as S3Event;
}
function event(...indices: number[]): S3Event {
  return { Records: indices.flatMap((index) => createS3Event(`raw/${PHOTO_ID}/${index}.jpg`).Records) };
}

// Evaluate real conditional expressions in memory, with dummy credentials and a loopback endpoint.
beforeAll(async () => {
  server = createRequire(import.meta.url)("dynalite")({ createTableMs: 0 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rawClient = new DynamoDBClient({
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: "us-east-1", credentials: { accessKeyId: "test", secretAccessKey: "test" }, maxAttempts: 1,
  });
  ddb = DynamoDBDocumentClient.from(rawClient, { marshallOptions: { removeUndefinedValues: true } });
  await rawClient.send(new CreateTableCommand({ TableName: TABLE_NAME,
    KeySchema: [{ AttributeName: "photoId", KeyType: "HASH" }],
    AttributeDefinitions: [{ AttributeName: "photoId", AttributeType: "S" }], BillingMode: "PAY_PER_REQUEST" }));
  store = createSessionStore(TABLE_NAME, ddb);
  images = await Promise.all(["#f00000", "#00f000", "#0000f0"].map((background) =>
    sharp({ create: { width: 400, height: 200, channels: 3, background } }).jpeg().toBuffer()));
  frame = await sharp({ create: { width: 1200, height: 3600, channels: 4, background: "#00000000" } }).png().toBuffer();
});
afterAll(async () => {
  rawClient?.destroy();
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(async () => {
  now = NOW_MS;
  vi.stubEnv("BUCKET_NAME", BUCKET); vi.stubEnv("TABLE_NAME", TABLE_NAME);
  vi.stubEnv("WS_ENDPOINT", WS_ENDPOINT); vi.stubEnv("ENVIRONMENT", "dev"); vi.stubEnv("STUB_DELAY_MS", "");
  clearComposeAssetCache();
  await put();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); clearComposeAssetCache(); });

function harness() {
  const trace: string[] = [];
  const finals = new Map<string, Record<string, any>>();
  const s3 = vi.fn(async (command: any) => {
    const { Key, Body, Metadata, ContentType, CacheControl } = command.input;
    switch (command.constructor.name) {
      case "GetObjectCommand":
        trace.push(`get:${Key}`);
        return { Body: Key.startsWith("raw/") ? images[Number(Key.slice(-5, -4)) - 1] : frame };
      case "PutObjectCommand":
        expect(command.input.IfNoneMatch).toBe("*");
        trace.push("s3:put");
        if (finals.has(Key)) throw Object.assign(new Error("Already exists"), { $metadata: { httpStatusCode: 412 } });
        finals.set(Key, { Body, Metadata, ContentType, CacheControl, ContentLength: Body.length });
        return {};
      case "HeadObjectCommand": trace.push("s3:head"); return finals.get(Key)!;
      default: throw new Error(`Unexpected S3 command ${command.constructor.name}`);
    }
  });
  const ws = vi.fn(async (command: any) => {
    expect(command.constructor.name).toBe("PostToConnectionCommand");
    const message = JSON.parse(Buffer.from(command.input.Data).toString());
    expect((await store.get(PHOTO_ID))?.status).toBe(message.status);
    trace.push("ws:post");
    return {};
  });
  const render = vi.fn<NonNullable<StubHandlerDeps["render"]>>(async () => { trace.push("render"); return images[0]; });
  const sleep = vi.fn(async (ms: number) => { trace.push(`sleep:${ms}`); });
  const deps: StubHandlerDeps = { ddbClient: ddb, s3Client: { send: s3 }, wsClient: { send: ws },
    sleepFn: sleep, nowMs: () => now, render };
  return { deps, s3, ws, render, sleep, trace, finals,
    run: (input = event(1, 2, 3)) => handler(input, undefined, deps),
    messages: () => ws.mock.calls.map(([command]) => ({ connectionId: command.input.ConnectionId,
      payload: JSON.parse(Buffer.from(command.input.Data).toString()) })) };
}

describe("three-capture development processor", () => {
  it.each<Verdict>(["nice", "naughty"])("renders all three captures with the stored %s verdict and print metadata", async (verdict) => {
    await put(initial(verdict));
    const h = harness(); delete h.deps.render;
    await h.run();
    const result = h.finals.get(`final/${PHOTO_ID}.jpg`)!;
    expect(result).toMatchObject({ ContentType: "image/jpeg", CacheControl: FINAL_CACHE_CONTROL,
      Metadata: { verdict, photoid: PHOTO_ID, schemaversion: "2" } });
    expect(FINAL_CACHE_CONTROL).toBe("public, max-age=300");
    expect(extractVerdictFromMetadata(result.Metadata)).toBe(verdict);
    expect(await sharp(result.Body).metadata()).toMatchObject({ format: "jpeg", width: 1200, height: 3600 });
    const { data, info } = await sharp(result.Body).raw().toBuffer({ resolveWithObject: true });
    [600, 1800, 3000].forEach((y, index) => {
      const offset = (y * info.width + 600) * info.channels;
      expect(data[offset + index]).toBeGreaterThan(220);
      expect(data[offset + (index + 1) % 3]).toBeLessThan(10);
    });
    expect(h.trace).toEqual([1, 2, 3].map((i) => `get:raw/${PHOTO_ID}/${i}.jpg`).concat([
      `sleep:${DEFAULT_STUB_DELAY_MS}`, `get:assets/frames/default/${verdict}.png`, "s3:put", "ws:post" ]));
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "done", verdict, finalKey: `final/${PHOTO_ID}.jpg` });
    expect(h.messages()).toEqual([{ connectionId: "conn-123", payload: {
      schemaVersion: 2, status: "done", key: `final/${PHOTO_ID}.jpg`, verdict } }]);
  });

  it("keeps duplicate/out-of-order collection connected, then renders in index order exactly once", async () => {
    const h = harness(); h.deps.nowMs = NOW_MS;
    await h.run(event(3, 1, 1));
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "connected", receivedShots: new Set(["3", "1"]) });
    expect(h.s3).not.toHaveBeenCalled(); expect(h.sleep).not.toHaveBeenCalled();
    await h.run(createS3Event(`raw%2F${PHOTO_ID}%2F2.jpg`));
    const rendered = h.render.mock.calls[0][0];
    expect(rendered.shots.map((shot) => shot.index)).toEqual([1, 2, 3]);
    expect(rendered.shots.map((shot) => shot.image)).toEqual(images);
    expect(rendered.verdict).toBe("nice");
    await h.run(event(3));
    expect(h.render).toHaveBeenCalledTimes(1); expect(h.finals.size).toBe(1);
    expect(h.messages()).toHaveLength(2); // Terminal duplicates replay the durable result.
  });

  it("ignores malformed keys, other buckets, non-create events, and empty envelopes without I/O", async () => {
    const h = harness(); const ddbSend = vi.fn(); h.deps.ddbClient = { send: ddbSend };
    for (const key of [`final/${PHOTO_ID}.jpg`, `work/${PHOTO_ID}/1.png`, "assets/hats/santa.png",
      `raw/${PHOTO_ID}.jpg`, `raw/${PHOTO_ID.toUpperCase()}/1.jpg`, `raw/${PHOTO_ID}/1.png`,
      `raw/${PHOTO_ID}/0.jpg`, `raw/${PHOTO_ID}/4.jpg`, "raw/not-a-uuid/1.jpg", "raw/%ZZ/1.jpg"]) {
      await h.run(createS3Event(key));
    }
    await h.run(createS3Event(`raw/${PHOTO_ID}/1.jpg`, "another-bucket"));
    const removed = event(1); removed.Records[0].eventName = "ObjectRemoved:Delete"; await h.run(removed);
    const other = event(1); other.Records[0].eventSource = "not:s3"; await h.run(other);
    await h.run({ Records: [] }); await h.run(null as unknown as S3Event);
    expect(ddbSend).not.toHaveBeenCalled(); expect(h.s3).not.toHaveBeenCalled();
    expect(h.ws).not.toHaveBeenCalled(); expect(h.sleep).not.toHaveBeenCalled();
  });

  it.each(["missing", "expired", "legacy"])("does not revive a %s session", async (kind) => {
    const item: any = initial();
    if (kind === "expired") item.ttl = Math.floor(now / 1000);
    if (kind === "legacy") delete item.schemaVersion;
    await put(item);
    const h = harness();
    await h.run(kind === "missing" ? createS3Event("raw/ffffffff-ffff-4fff-8fff-ffffffffffff/1.jpg") : event(1, 2, 3));
    expect(h.s3).not.toHaveBeenCalled(); expect(h.ws).not.toHaveBeenCalled();
  });

  it.each(["missing analysis", "null analysis", "array analysis", "empty analysis", "empty faces", "width", "height", "ratio", "missing verdict", "invalid verdict"])(
    "stores a safe typed error for %s without a final write", async (kind) => {
      const item: any = initial(); const shot = item.shots["2"];
      if (kind === "missing analysis") delete shot.analysis;
      if (kind === "null analysis") shot.analysis = null;
      if (kind === "array analysis") shot.analysis = [];
      if (kind === "empty analysis") shot.analysis = {};
      if (kind === "empty faces") shot.analysis.faces = [];
      if (kind === "width") shot.analysis.width = 0;
      if (kind === "height") shot.analysis.height = 200.5;
      if (kind === "ratio") shot.analysis.smileRatio = 6;
      if (kind === "missing verdict") delete item.verdict;
      if (kind === "invalid verdict") item.verdict = "maybe";
      await put(item); const h = harness(); await h.run();
      const code = kind === "empty faces" ? "NO_FACE" : "INVALID_ANALYSIS";
      expect(await store.get(PHOTO_ID)).toMatchObject({ status: "error", errorCode: code });
      expect(h.messages()[0].payload).toMatchObject({ schemaVersion: 2, status: "error", code });
      expect(h.finals.size).toBe(0); expect(h.render).not.toHaveBeenCalled();
    });

  it("classifies bad JPEGs and missing assets as terminal, with no leaked SDK details", async () => {
    const h = harness(); h.s3.mockResolvedValueOnce({ Body: Buffer.from("bad JPEG") });
    await h.run(); expect(await store.get(PHOTO_ID)).toMatchObject({ status: "error", errorCode: "INVALID_ANALYSIS" });
    await put(); const missing = harness();
    missing.render.mockRejectedValueOnce(new TerminalInputError("ASSET_MISSING", "The required event frame is missing"));
    await missing.run(); expect(await store.get(PHOTO_ID)).toMatchObject({ status: "error", errorCode: "ASSET_MISSING" });
    expect(missing.finals.size).toBe(0);
  });

  it.each(["read", "render", "write"])("recovers a transient %s failure only after the lease expires", async (stage) => {
    const h = harness(); const error = new Error("Infrastructure unavailable");
    if (stage === "read") h.s3.mockRejectedValueOnce(error);
    if (stage === "render") h.render.mockRejectedValueOnce(error);
    if (stage === "write") {
      const send = h.s3.getMockImplementation()!;
      h.s3.mockImplementationOnce(send).mockImplementationOnce(send).mockImplementationOnce(send).mockRejectedValueOnce(error);
    }
    await expect(h.run()).rejects.toThrow("Infrastructure unavailable");
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "processing" });
    expect((await store.get(PHOTO_ID))?.errorCode).toBeUndefined(); expect(h.ws).not.toHaveBeenCalled();
    await expect(h.run(event(3))).rejects.toBeInstanceOf(LeaseLostError);
    now += 45000; await h.run(event(3));
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "done" });
  });

  it("recovers a crash after the final PUT via conditional PUT and verified HEAD, without overwrite", async () => {
    const h = harness(); h.deps.store = { ...store, finish: vi.fn(store.finish).mockRejectedValueOnce(new Error("DDB unavailable")) };
    await expect(h.run()).rejects.toThrow("DDB unavailable");
    const saved = h.finals.get(`final/${PHOTO_ID}.jpg`);
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "processing" });
    now += 45000; await h.run(event(3));
    expect(h.trace).toContain("s3:head"); expect(h.finals.get(`final/${PHOTO_ID}.jpg`)).toBe(saved);
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "done" });
  });

  it("admits one concurrent finalizer and fences a stale worker before its final write", async () => {
    const h = harness(); await h.run(event(1, 2));
    let release!: () => void; let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    h.render.mockImplementationOnce(async () => { entered(); await barrier; return images[0]; });
    const old = h.run(event(3)); const rejected = expect(old).rejects.toBeInstanceOf(LeaseLostError);
    await started;
    await expect(h.run(event(3))).rejects.toBeInstanceOf(LeaseLostError);
    expect(h.render).toHaveBeenCalledTimes(1);
    now += 45000; await h.run(event(3)); release(); await rejected;
    expect(h.trace.filter((entry) => entry === "s3:put")).toHaveLength(1);
    expect(await store.get(PHOTO_ID)).toMatchObject({ status: "done" });
  });

  it.each(["done", "error"])("preserves durable %s when notification fails, then replays to the latest connection", async (status) => {
    const h = harness();
    if (status === "error") h.render.mockRejectedValueOnce(new TerminalInputError("INVALID_ANALYSIS", "Bad capture"));
    h.ws.mockRejectedValueOnce(new Error("WS unavailable"));
    await expect(h.run()).rejects.toThrow("WS unavailable");
    expect((await store.get(PHOTO_ID))?.status).toBe(status);
    const rendered = h.render.mock.calls.length;
    await ddb.send(new UpdateCommand({ TableName: TABLE_NAME, Key: { photoId: PHOTO_ID },
      UpdateExpression: "SET connectionId = :c", ExpressionAttributeValues: { ":c": "new-connection" } }));
    await h.run(event(3));
    expect(h.render).toHaveBeenCalledTimes(rendered);
    expect(h.messages().at(-1)).toMatchObject({ connectionId: "new-connection", payload: { schemaVersion: 2, status } });
  });

  it("treats 410 as benign and does not demote done", async () => {
    const h = harness(); h.ws.mockRejectedValueOnce(new GoneException({ message: "gone", $metadata: { httpStatusCode: 410 } }));
    await h.run(); expect((await store.get(PHOTO_ID))?.status).toBe("done");
  });

  it("propagates database failures without attempting a blanket terminal error write", async () => {
    const h = harness(); const send = vi.fn().mockRejectedValue(new Error("DDB unavailable")); h.deps.ddbClient = { send };
    await expect(h.run()).rejects.toThrow("DDB unavailable");
    expect(send).toHaveBeenCalledTimes(1); expect(h.s3).not.toHaveBeenCalled(); expect(h.ws).not.toHaveBeenCalled();
    expect((await store.get(PHOTO_ID))?.status).toBe("connected");
  });

  it("refuses production before all side effects, including empty events", async () => {
    vi.stubEnv("ENVIRONMENT", "prod"); const h = harness();
    for (const input of [event(1, 2, 3), { Records: [] }]) await expect(h.run(input)).rejects.toThrow("cannot run in production");
    expect(h.s3).not.toHaveBeenCalled(); expect(h.ws).not.toHaveBeenCalled(); expect(h.sleep).not.toHaveBeenCalled();
    expect((await store.get(PHOTO_ID))?.receivedShots).toBeUndefined();
  });

  it("bounds delay to 0–5000 and preserves default/custom injection behavior", async () => {
    for (const [raw, expected] of [[undefined, 2000], ["", 2000], ["  ", 2000], ["0", 0], ["350", 350], ["5000", 5000]] as const) {
      expect(parseStubDelayMs(raw)).toBe(expected);
      await put(); vi.stubEnv("STUB_DELAY_MS", raw ?? ""); const h = harness(); await h.run();
      expect(h.sleep).toHaveBeenCalledExactlyOnceWith(expected);
    }
    for (const bad of ["-1", "1.5", "abc", "Infinity", "1e3", "5001", "99999999999999999999999"]) {
      expect(() => parseStubDelayMs(bad)).toThrow(RangeError);
    }
    vi.stubEnv("STUB_DELAY_MS", "5001"); await expect(harness().run()).rejects.toThrow(RangeError);
  });

  it.each(["BUCKET_NAME", "TABLE_NAME", "WS_ENDPOINT"])("requires %s before I/O", async (name) => {
    vi.stubEnv(name, ""); const h = harness();
    await expect(h.run()).rejects.toThrow(`Missing required environment variable: ${name}`);
    expect(h.s3).not.toHaveBeenCalled(); expect(h.ws).not.toHaveBeenCalled();
  });
});
