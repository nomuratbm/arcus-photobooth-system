import { createRequire } from "node:module";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { S3Event } from "aws-lambda";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptShotAnalysis, canonicalAnalysisHash, createSessionStore, createThreeShotHandler,
  LeaseLostError, TerminalInputError, setStatus,
  type AcceptShotAnalysisOptions, type DdbSendClient, type FaceAnalysis,
  type KioskMessage, type SessionProcessorDependencies, type SessionStore, type ShotIndex,
  type ThreeShotSessionItem,
} from "../index.js";

const TABLE = "sessions-test";
const ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const BUCKET = "photo-test";
const START = 1700000000000;
let server: Server;
let rawClient: DynamoDBClient;
let ddb: DynamoDBDocumentClient;
let store: SessionStore;
let now: number;

function initial(): ThreeShotSessionItem {
  const shot = (ratio: number) => ({
    analysisHash: "a".repeat(64),
    analysis: { width: 100, height: 100, smileRatio: ratio, faces: [] },
  });
  return {
    schemaVersion: 2, photoId: ID, eventId: "default", status: "connected", ttl: START / 1000 + 3600,
    connectionId: "socket", shots: { "1": shot(0.6), "2": shot(0.9), "3": shot(0.9) },
    smileRatio: (0.6 + 0.9 + 0.9) / 3, verdict: "nice",
  };
}

async function put(item: ThreeShotSessionItem = initial()) {
  await ddb.send(new PutCommand({ TableName: TABLE, Item: item }));
}

function event(...indices: ShotIndex[]): S3Event {
  return { Records: indices.map((index) => ({
    eventSource: "aws:s3", eventName: "ObjectCreated:Put",
    s3: { bucket: { name: BUCKET }, object: { key: `raw/${ID}/${index}.jpg` } },
  })) } as S3Event;
}

function harness() {
  let sequence = 0;
  const objects = new Map<string, Buffer>();
  const deps: SessionProcessorDependencies = {
    bucket: BUCKET, store, nowMs: () => now, newLeaseToken: () => `lease-${++sequence}`,
    readAndValidateRaw: vi.fn<SessionProcessorDependencies["readAndValidateRaw"]>(async ({ key }) => Buffer.from(key)),
    render: vi.fn<SessionProcessorDependencies["render"]>(async ({ shots }) => Buffer.concat(shots.map((shot) => shot.image))),
    writeFinal: vi.fn<SessionProcessorDependencies["writeFinal"]>(async ({ photoId, jpegBuffer, ifNoneMatch }) => {
      expect(ifNoneMatch).toBe("*");
      const key = `final/${photoId}.jpg`;
      if (!objects.has(key)) objects.set(key, jpegBuffer);
      return key;
    }),
    notify: vi.fn<SessionProcessorDependencies["notify"]>(async (_id, message) => {
      expect((await store.get(ID))?.status).toBe(message.status);
      return { delivered: true, connectionId: "socket" };
    }),
  };
  return { deps, objects, handler: createThreeShotHandler(deps) };
}

// In-process, memory-only DynamoDB emulator evaluates the actual expressions.
// Dummy credentials and an explicit loopback endpoint prevent any AWS access.
beforeAll(async () => {
  const dynalite = createRequire(import.meta.url)("dynalite");
  server = dynalite({ createTableMs: 0 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  rawClient = new DynamoDBClient({
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: "us-east-1", credentials: { accessKeyId: "test", secretAccessKey: "test" }, maxAttempts: 1,
  });
  ddb = DynamoDBDocumentClient.from(rawClient, { marshallOptions: { removeUndefinedValues: true } });
  await rawClient.send(new CreateTableCommand({
    TableName: TABLE, KeySchema: [{ AttributeName: "photoId", KeyType: "HASH" }],
    AttributeDefinitions: [{ AttributeName: "photoId", AttributeType: "S" }], BillingMode: "PAY_PER_REQUEST",
  }));
  store = createSessionStore(TABLE, ddb);
});

afterAll(async () => {
  rawClient?.destroy();
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(async () => { now = START; await put(); });

describe("DynamoDB receipt and lease coordination", () => {
  it("keeps collection connected and receipts unique for duplicate/out-of-order arrivals", async () => {
    for (const index of [3, 1, 1, 2] as const) await store.recordReceipt(ID, index, now);
    expect(await store.get(ID)).toMatchObject({ status: "connected", receivedShots: new Set(["1", "2", "3"]) });
    expect(await store.claim(ID, "worker", now)).toMatchObject({
      status: "processing", leaseToken: "worker", leaseExpiresAt: START / 1000 + 45,
    });
  });

  it("allows the next analysis to be accepted after shot 1 arrives", async () => {
    const session = initial();
    delete session.shots["2"]; delete session.shots["3"];
    delete session.smileRatio; delete session.verdict;
    await put(session);
    await store.recordReceipt(ID, 1, now);
    const analysis = initial().shots["2"]!.analysis;
    await acceptShotAnalysis({ tableName: TABLE, photoId: ID, index: 2,
      eventId: "default", analysis, nowMs: now, client: ddb });
    expect((await store.get(ID))?.shots?.["2"])
      .toEqual({ analysis, analysisHash: canonicalAnalysisHash(analysis) });
    expect(await store.claim(ID, "early", now)).toBeNull();
  });

  it("grants exactly one concurrent claim and recovers only at lease expiration", async () => {
    for (const index of [1, 2, 3] as const) await store.recordReceipt(ID, index, now);
    const claims = await Promise.all([store.claim(ID, "a", now), store.claim(ID, "b", now)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const token = claims.find(Boolean)!.leaseToken!;
    expect(await store.claim(ID, "new", now + 44999)).toBeNull();
    expect(await store.claim(ID, "new", now + 45000)).toMatchObject({ leaseToken: "new" });
    const result: KioskMessage = { schemaVersion: 2, status: "done", key: `final/${ID}.jpg`, verdict: "nice" };
    expect(await store.finish(ID, token, result, now + 45000)).toBe(false);
    expect(await store.finish(ID, "new", result, now + 45000)).toBe(true);
    expect(await store.get(ID)).toMatchObject({ status: "done", finalKey: result.key });
  });

  it("blocks unfenced legacy writes, wrong verdicts, and expired lease terminal writes", async () => {
    for (const index of [1, 2, 3] as const) await store.recordReceipt(ID, index, now);
    await store.claim(ID, "a", now);
    for (const status of ["processing", "done", "error"] as const) {
      const transition = status === "error" ? { status, errorCode: "INTERNAL" as const, errorMessage: "late" }
        : status === "done" ? { status, verdict: "nice" as const } : { status };
      expect(await setStatus({ tableName: TABLE, photoId: ID, client: ddb, nowMs: now, ...transition }))
        .toMatchObject({ updated: false });
    }
    expect(await store.finish(ID, "a", { schemaVersion: 2, status: "done", key: `final/${ID}.jpg`, verdict: "naughty" }, now)).toBe(false);
    expect(await store.finish(ID, "a", { schemaVersion: 2, status: "error", code: "INTERNAL", message: "late" }, now + 45000)).toBe(false);
    await expect(store.assertLease(ID, "a", now + 45000)).rejects.toBeInstanceOf(LeaseLostError);
  });

  it.each(["missing", "expired", "legacy", "done", "error"])("does not resurrect %s records", async (kind) => {
    const item = initial();
    if (kind === "expired") item.ttl = START / 1000;
    if (kind === "done" || kind === "error") item.status = kind;
    if (kind === "legacy") delete (item as { schemaVersion?: number }).schemaVersion;
    if (kind === "missing") item.photoId = "00000000-0000-4000-8000-000000000000";
    await put(item);
    const id = kind === "missing" ? "ffffffff-ffff-4fff-8fff-ffffffffffff" : ID;
    for (const index of [1, 2, 3] as const) await store.recordReceipt(id, index, now);
    expect(await store.claim(id, "a", now)).toBeNull();
    expect((await store.get(id))?.receivedShots).toBeUndefined();
  });
});

describe("immutable analysis acceptance against DynamoDB expressions", () => {
  const face = {
    box: { x: 0, y: 0, width: 100, height: 100 }, confidence: 1,
    leftEye: { x: 25, y: 30 }, rightEye: { x: 75, y: 30 }, nose: { x: 50, y: 50 },
    mouthLeft: { x: 20, y: 70 }, mouthRight: { x: 80, y: 70 },
  };
  const analysis = (ratio = 0.8, count = 1): FaceAnalysis => ({
    width: 100, height: 100, smileRatio: ratio, faces: Array.from({ length: count }, () => face),
  });
  const accept = (index: ShotIndex, value = analysis(), overrides: Partial<AcceptShotAnalysisOptions> = {}) =>
    acceptShotAnalysis({ tableName: TABLE, photoId: ID, index, eventId: "default",
      analysis: value, nowMs: now, client: ddb, ...overrides });

  beforeEach(async () => {
    const item = initial(); item.shots = {}; delete item.verdict; delete item.smileRatio;
    await put(item);
  });

  // Both callers reach their conditional write using the same pre-write snapshot.
  function concurrentClient(): DdbSendClient {
    let writes = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    return { send: async (command) => {
      if (command instanceof UpdateCommand) {
        if (++writes === 2) release();
        await barrier;
      }
      return ddb.send(command);
    } };
  }

  it("accepts sequential shots and atomically stores the equally weighted third-shot verdict", async () => {
    const ttl = initial().ttl;
    expect(await accept(1, analysis(0.3))).toEqual({ ttl });
    await store.recordReceipt(ID, 1, now);
    expect(await accept(2, analysis(0.6))).toEqual({ ttl });
    expect((await store.get(ID))?.verdict).toBeUndefined();
    const verdictFn = vi.fn(() => "nice" as const);
    expect(await accept(3, analysis(1.5, 20), { verdictFn })).toEqual({ ttl, verdict: "nice" });
    expect(verdictFn).toHaveBeenCalledExactlyOnceWith((0.3 + 0.6 + 1.5) / 3);
    expect(await store.get(ID)).toMatchObject({ status: "connected", verdict: "nice",
      smileRatio: (0.3 + 0.6 + 1.5) / 3, receivedShots: new Set(["1"]) });
    const retryVerdict = vi.fn(() => "naughty" as const);
    expect(await accept(3, analysis(1.5, 20), { verdictFn: retryVerdict })).toEqual({ ttl, verdict: "nice" });
    expect(retryVerdict).not.toHaveBeenCalled();
  });

  it("canonicalizes property order and negative zero without rewriting accepted data", async () => {
    const original = analysis(0);
    await accept(1, original);
    const reordered = { faces: original.faces.map((f) => ({ ...f,
      box: { height: 100, width: 100, y: -0, x: -0 }, leftEye: { y: 30, x: 25 } })),
      smileRatio: -0, height: 100, width: 100 };
    expect(canonicalAnalysisHash(reordered)).toBe(canonicalAnalysisHash(original));
    expect(await accept(1, reordered, { nowMs: now + 1000 })).toEqual({ ttl: initial().ttl });
    expect((await store.get(ID))?.updatedAt).toBe(now);
    await expect(accept(1, analysis(0.1))).rejects.toMatchObject({ code: "ANALYSIS_CONFLICT" });
    expect((await store.get(ID))?.shots?.["1"]?.analysis).toEqual(original);
  });

  it("accepts identical concurrent retries after the losing conditional write", async () => {
    const client = concurrentClient();
    const results = await Promise.all([accept(1, analysis(), { client }), accept(1, analysis(), { client })]);
    expect(results).toEqual([{ ttl: initial().ttl }, { ttl: initial().ttl }]);
    expect(Object.keys((await store.get(ID))!.shots!)).toEqual(["1"]);
  });

  it("allows only one of two conflicting concurrent analyses", async () => {
    const client = concurrentClient();
    const results = await Promise.allSettled([
      accept(1, analysis(0.5), { client }), accept(1, analysis(1.5), { client }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "ANALYSIS_CONFLICT" },
    });
  });

  it("fences earlier analysis hashes and leaves shot three absent on a stale snapshot", async () => {
    await accept(1); await accept(2);
    const client: DdbSendClient = { send: async (command) => {
      if (command instanceof UpdateCommand) {
        await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { photoId: ID },
          UpdateExpression: "SET shots.#one.analysisHash = :hash",
          ExpressionAttributeNames: { "#one": "1" }, ExpressionAttributeValues: { ":hash": "b".repeat(64) } }));
      }
      return ddb.send(command);
    } };
    await expect(accept(3, analysis(), { client })).rejects.toMatchObject({ code: "SESSION_UNAVAILABLE" });
    expect((await store.get(ID))?.shots?.["3"]).toBeUndefined();
    expect((await store.get(ID))?.verdict).toBeUndefined();
  });

  it.each(["missing", "expired", "short_ttl", "processing", "done", "error", "legacy", "event", "sequence"])(
    "rejects %s without adding analysis", async (kind) => {
      const item = initial(); item.shots = {};
      if (kind === "expired") item.ttl = now / 1000;
      if (kind === "short_ttl") item.ttl = now / 1000 + 59;
      if (kind === "processing" || kind === "done" || kind === "error") item.status = kind;
      if (kind === "legacy") delete (item as { schemaVersion?: number }).schemaVersion;
      if (kind === "event") item.eventId = "other";
      await put(item);
      await expect(accept(kind === "sequence" ? 2 : 1, analysis(),
        kind === "missing" ? { photoId: "ffffffff-ffff-4fff-8fff-ffffffffffff" } : {}))
        .rejects.toMatchObject({ code: "SESSION_UNAVAILABLE" });
      expect((await store.get(ID))?.shots).toEqual({});
    },
  );

  it("requires minimum lifetime and prioritizes availability over retry conflicts", async () => {
    const item = initial(); item.shots = {}; item.ttl = now / 1000 + 60; await put(item);
    expect(await accept(1)).toEqual({ ttl: item.ttl });
    await expect(accept(1, analysis(1.5), { nowMs: now + 1000 }))
      .rejects.toMatchObject({ code: "SESSION_UNAVAILABLE" });
  });

  it("does not partially store shot three when verdict derivation fails", async () => {
    await accept(1); await accept(2);
    await expect(accept(3, analysis(), { verdictFn: () => null }))
      .rejects.toMatchObject({ code: "INVALID_ANALYSIS" });
    expect((await store.get(ID))?.shots?.["3"]).toBeUndefined();
    expect((await store.get(ID))?.verdict).toBeUndefined();
  });

  it("propagates failed persistence without accepting or rewriting a capture", async () => {
    const client: DdbSendClient = { send: async (command) => {
      if (command instanceof UpdateCommand) throw new Error("unavailable");
      return ddb.send(command);
    } };
    await expect(accept(1, analysis(), { client })).rejects.toThrow("unavailable");
    expect((await store.get(ID))?.shots).toEqual({});
  });
});

describe("three-shot processor recovery", () => {
  it("renders three distinct images in order and durably completes before notifying", async () => {
    const { handler, deps } = harness();
    await handler(event(3, 1, 1));
    expect(deps.render).not.toHaveBeenCalled();
    await handler(event(2));
    const call = vi.mocked(deps.render).mock.calls[0][0];
    expect(call.shots.map((shot) => shot.index)).toEqual([1, 2, 3]);
    expect(call.shots.map((shot) => shot.image.toString())).toEqual([1, 2, 3].map((i) => `raw/${ID}/${i}.jpg`));
    expect(call.verdict).toBe("nice");
    expect(await store.get(ID)).toMatchObject({ status: "done", finalKey: `final/${ID}.jpg` });
    await handler(event(1, 2, 3));
    expect(deps.render).toHaveBeenCalledTimes(1);
    expect(deps.notify).toHaveBeenCalledTimes(4);
  });

  it("concurrent third shots cannot render twice", async () => {
    const { handler, deps } = harness();
    await handler(event(1, 2));
    const results = await Promise.allSettled([handler(event(3)), handler(event(3))]);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    expect(deps.render).toHaveBeenCalledTimes(1);
    expect((await store.get(ID))?.status).toBe("done");
  });

  it("retries a crash after acquisition using the original event once the lease expires", async () => {
    const { handler, deps } = harness();
    vi.mocked(deps.readAndValidateRaw).mockRejectedValueOnce(new Error("S3 unavailable"));
    await expect(handler(event(1, 2, 3))).rejects.toThrow("S3 unavailable");
    expect((await store.get(ID))?.status).toBe("processing");
    await expect(handler(event(3))).rejects.toBeInstanceOf(LeaseLostError);
    now += 45000;
    await handler(event(3));
    expect((await store.get(ID))?.status).toBe("done");
  });

  it("recovers a crash after final PUT without replacing the existing image", async () => {
    const { handler, deps, objects } = harness();
    const finish = store.finish.bind(store);
    deps.store = { ...store, finish: vi.fn().mockRejectedValueOnce(new Error("DDB unavailable")).mockImplementation(finish) };
    await expect(handler(event(1, 2, 3))).rejects.toThrow("DDB unavailable");
    const first = objects.get(`final/${ID}.jpg`);
    expect(first).toBeDefined();
    now += 45000;
    vi.mocked(deps.render).mockResolvedValueOnce(Buffer.from("retry rendering"));
    await handler(event(3));
    expect(objects.get(`final/${ID}.jpg`)).toBe(first);
    expect((await store.get(ID))?.status).toBe("done");
  });

  it("fences a stale worker before its final write", async () => {
    const { handler, deps } = harness();
    vi.mocked(deps.render).mockImplementationOnce(async () => {
      now += 45000;
      expect(await store.claim(ID, "replacement", now)).not.toBeNull();
      return Buffer.from("stale");
    });
    await expect(handler(event(1, 2, 3))).rejects.toBeInstanceOf(LeaseLostError);
    expect(deps.writeFinal).not.toHaveBeenCalled();
    expect((await store.get(ID))?.leaseToken).toBe("replacement");
  });

  it("cannot overwrite a newer image even when the old S3 request completes late", async () => {
    const { handler, deps, objects } = harness();
    const write = deps.writeFinal;
    vi.mocked(deps.render).mockResolvedValueOnce(Buffer.from("old"));
    deps.writeFinal = vi.fn(async (input) => {
      if (input.jpegBuffer.toString() === "old") {
        now += 45000;
        await handler(event(3));
      }
      return write(input);
    });
    await expect(handler(event(1, 2, 3))).rejects.toBeInstanceOf(LeaseLostError);
    expect(objects.get(`final/${ID}.jpg`)?.toString()).not.toBe("old");
    expect((await store.get(ID))?.status).toBe("done");
  });

  it("leaves done durable on delivery failure and replays without rerendering", async () => {
    const { handler, deps } = harness();
    vi.mocked(deps.notify).mockRejectedValueOnce(new Error("WebSocket unavailable"));
    await expect(handler(event(1, 2, 3))).rejects.toThrow("WebSocket unavailable");
    expect((await store.get(ID))?.status).toBe("done");
    await handler(event(3));
    expect(deps.render).toHaveBeenCalledTimes(1);
    expect(deps.notify).toHaveBeenCalledTimes(2);
  });

  it("persists typed invalid input under the lease and replays the error", async () => {
    const { handler, deps } = harness();
    vi.mocked(deps.readAndValidateRaw).mockRejectedValueOnce(new TerminalInputError("NO_FACE", "No usable face"));
    await handler(event(1, 2, 3));
    expect(await store.get(ID)).toMatchObject({ status: "error", errorCode: "NO_FACE", error: "No usable face" });
    await handler(event(3));
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(deps.writeFinal).not.toHaveBeenCalled();
  });

  it("rejects missing accepted analyses with a durable typed error", async () => {
    const item = initial(); delete item.shots["2"]; await put(item);
    const { handler, deps } = harness();
    await handler(event(1, 2, 3));
    expect(await store.get(ID)).toMatchObject({ status: "error", errorCode: "INVALID_ANALYSIS" });
    expect(deps.render).not.toHaveBeenCalled();
  });

  it("does not process unexpected buckets, malformed keys or non-create events", async () => {
    const { handler, deps } = harness();
    const invalid = event(1, 2, 3);
    invalid.Records[0].s3.bucket.name = "another-bucket";
    invalid.Records[1].s3.object.key = "raw/%ZZ/2.jpg";
    invalid.Records[2].eventName = "ObjectRemoved:Delete";
    await handler(invalid);
    expect((await store.get(ID))?.receivedShots).toBeUndefined();
    expect(deps.render).not.toHaveBeenCalled();
  });

  it("does not complete when the session expires during rendering", async () => {
    const { handler, deps } = harness();
    vi.mocked(deps.render).mockImplementationOnce(async () => { now += 3600000; return Buffer.from("late"); });
    await expect(handler(event(1, 2, 3))).rejects.toBeInstanceOf(LeaseLostError);
    expect(deps.writeFinal).not.toHaveBeenCalled();
  });

  it("rethrows store/infrastructure failures instead of acknowledging lost receipts", async () => {
    const { handler, deps } = harness();
    deps.store = { ...store, recordReceipt: vi.fn().mockRejectedValue(new Error("throttled")) };
    await expect(handler(event(1))).rejects.toThrow("throttled");
    expect(deps.notify).not.toHaveBeenCalled();
  });
});
