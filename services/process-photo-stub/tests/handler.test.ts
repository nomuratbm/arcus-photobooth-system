import { GoneException } from "@aws-sdk/client-apigatewaymanagementapi";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import type { S3Event } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { extractVerdictFromMetadata } from "../../../apps/kiosk/app/print/_lib/photos.js";
import type {
  DdbSendClient,
  FaceAnalysis,
  PhotoSessionItem,
  S3SendClient,
  Verdict,
  WsSendClient,
} from "../../../shared/lib/index.js";
import {
  DEFAULT_STUB_DELAY_MS,
  FINAL_CACHE_CONTROL,
  handler,
  parseStubDelayMs,
} from "../src/index.js";

const TABLE_NAME = "arcus-photobooth-sessions-dev";
const WS_ENDPOINT = "wss://abc123.execute-api.ap-southeast-1.amazonaws.com/dev";
const BUCKET = "arcus-photobooth-dev";
const PHOTO_ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const NOW_MS = 1_700_000_000_500;
const FUTURE_TTL = Math.floor(NOW_MS / 1000) + 3600;
const EXPIRED_TTL = Math.floor(NOW_MS / 1000) - 60;

const SAMPLE_ANALYSIS: FaceAnalysis = {
  width: 896,
  height: 1200,
  smileRatio: 1.06,
  faces: [
    {
      box: { x: 360, y: 262, width: 196, height: 250 },
      confidence: 0.99,
      leftEye: { x: 411, y: 374 },
      rightEye: { x: 493, y: 365 },
      nose: { x: 459, y: 416 },
      mouthLeft: { x: 420, y: 456 },
      mouthRight: { x: 507, y: 446 },
    },
  ],
};

function createS3Event(key: string, bucket = BUCKET): S3Event {
  return {
    Records: [
      {
        eventVersion: "2.1",
        eventSource: "aws:s3",
        awsRegion: "ap-southeast-1",
        eventTime: new Date(NOW_MS).toISOString(),
        eventName: "ObjectCreated:Put",
        userIdentity: { principalId: "AWS" },
        requestParameters: { sourceIPAddress: "127.0.0.1" },
        responseElements: { "x-amz-request-id": "req", "x-amz-id-2": "req2" },
        s3: {
          s3SchemaVersion: "1.0",
          configurationId: "stub-trigger",
          bucket: {
            name: bucket,
            ownerIdentity: { principalId: "owner" },
            arn: `arn:aws:s3:::${bucket}`,
          },
          object: {
            key,
            size: 102400,
            eTag: "etag123",
            sequencer: "001",
          },
        },
      },
    ],
  };
}

type StoredSession = Record<string, unknown>;

interface MockDdbOptions {
  onBeforeUpdate?: (
    targetStatus: unknown,
    store: Map<string, StoredSession>,
  ) => void;
  failOnTargetStatus?: string;
  failOnGetCall?: number;
}

function createInMemoryDdb(
  initial: Record<string, StoredSession> = {},
  trace?: string[],
  options: MockDdbOptions = {},
): {
  client: DdbSendClient;
  store: Map<string, StoredSession>;
  commands: Array<{ name: string; input: Record<string, any> }>;
} {
  const store = new Map<string, StoredSession>(
    Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]),
  );
  const commands: Array<{ name: string; input: Record<string, any> }> = [];
  let getCallCount = 0;

  const client: DdbSendClient = {
    async send(command: any): Promise<any> {
      const name = command?.constructor?.name ?? "UnknownCommand";
      const input = (command?.input ?? {}) as Record<string, any>;
      commands.push({ name, input });

      if (name === "GetCommand") {
        getCallCount += 1;
        if (options.failOnGetCall === getCallCount) {
          throw new Error("DDB GetItem throttled");
        }
        const photoId = input.Key?.photoId as string;
        const item = store.get(photoId);
        return item ? { Item: structuredClone(item) } : {};
      }

      if (name === "UpdateCommand") {
        const photoId = input.Key?.photoId as string;
        const names = (input.ExpressionAttributeNames ?? {}) as Record<
          string,
          string
        >;
        const values = (input.ExpressionAttributeValues ?? {}) as Record<
          string,
          unknown
        >;
        const targetStatus = values[":status"];

        if (options.failOnTargetStatus === targetStatus) {
          throw new Error(`DDB write failed for ${String(targetStatus)}`);
        }

        options.onBeforeUpdate?.(targetStatus, store);

        const current = store.get(photoId);
        const nowSec = values[":nowSec"] as number;
        const allowedPrevious = Object.entries(values)
          .filter(([k]) => k.startsWith(":prev"))
          .map(([, v]) => v);

        const passesCondition =
          current !== undefined &&
          typeof current.ttl === "number" &&
          current.ttl >= nowSec &&
          allowedPrevious.includes(current.status);

        if (!passesCondition) {
          const err = new ConditionalCheckFailedException({
            message: "The conditional request failed",
            $metadata: { httpStatusCode: 400 },
          });
          if (current !== undefined) {
            (err as unknown as { Item?: StoredSession }).Item =
              structuredClone(current);
          }
          throw err;
        }

        const next: StoredSession = structuredClone(current);
        const updateExpr = String(input.UpdateExpression ?? "");
        const [setSection, removeSection] = updateExpr.split(" REMOVE ");

        if (setSection?.startsWith("SET ")) {
          const assignments = setSection
            .slice(4)
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean);
          for (const assignment of assignments) {
            const [lhs, rhs] = assignment.split("=").map((part) => part.trim());
            const attrName = lhs.startsWith("#") ? names[lhs] : lhs;
            next[attrName] = values[rhs];
          }
        }

        if (removeSection) {
          const removals = removeSection
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean);
          for (const token of removals) {
            const attrName = token.startsWith("#") ? names[token] : token;
            delete next[attrName];
          }
        }

        store.set(photoId, next);
        trace?.push(`ddb:${String(targetStatus)}`);
        return {};
      }

      throw new Error(`Unexpected DynamoDB command: ${name}`);
    },
  };

  return { client, store, commands };
}

function createMockS3(
  trace?: string[],
  errorToThrow?: Error,
): {
  client: S3SendClient;
  commands: CopyObjectCommand[];
} {
  const commands: CopyObjectCommand[] = [];
  const client: S3SendClient = {
    async send(command: unknown): Promise<Record<string, never>> {
      if (!(command instanceof CopyObjectCommand)) {
        throw new Error("Expected CopyObjectCommand");
      }
      commands.push(command);
      trace?.push("s3:copy");
      if (errorToThrow) {
        throw errorToThrow;
      }
      return {};
    },
  };
  return { client, commands };
}

function createMockWs(
  trace?: string[],
  errorToThrow?: Error,
): {
  client: WsSendClient;
  messages: Array<{ connectionId: string; payload: Record<string, unknown> }>;
} {
  const messages: Array<{
    connectionId: string;
    payload: Record<string, unknown>;
  }> = [];
  const client: WsSendClient = {
    async send(command: any): Promise<Record<string, never>> {
      if (command?.constructor?.name !== "PostToConnectionCommand") {
        throw new Error("Expected PostToConnectionCommand");
      }
      const connectionId = String(command.input.ConnectionId);
      const rawData = command.input.Data;
      const text = Buffer.isBuffer(rawData)
        ? rawData.toString("utf8")
        : new TextDecoder().decode(rawData);
      messages.push({
        connectionId,
        payload: JSON.parse(text) as Record<string, unknown>,
      });
      trace?.push("ws:post");
      if (errorToThrow) {
        throw errorToThrow;
      }
      return {};
    },
  };
  return { client, messages };
}

describe("process-photo-stub handler", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.BUCKET_NAME = BUCKET;
    process.env.TABLE_NAME = TABLE_NAME;
    process.env.WS_ENDPOINT = WS_ENDPOINT;
    delete process.env.STUB_DELAY_MS;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it.each<Verdict>(["nice", "naughty"])(
    'processes a "%s" photo in order: processing -> delay -> S3 copy -> done -> WS notify',
    async (verdict) => {
      const trace: string[] = [];
      const session: PhotoSessionItem = {
        photoId: PHOTO_ID,
        connectionId: "conn-123",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict,
        ttl: FUTURE_TTL,
      };
      const ddb = createInMemoryDdb({ [PHOTO_ID]: { ...session } }, trace);
      const s3 = createMockS3(trace);
      const ws = createMockWs(trace);
      const sleepFn = vi.fn(async (ms: number) => {
        trace.push(`sleep:${ms}`);
      });

      await handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      });

      expect(trace).toEqual([
        "ddb:processing",
        `sleep:${DEFAULT_STUB_DELAY_MS}`,
        "s3:copy",
        "ddb:done",
        "ws:post",
      ]);

      expect(sleepFn).toHaveBeenCalledTimes(1);
      expect(sleepFn).toHaveBeenCalledWith(DEFAULT_STUB_DELAY_MS);

      expect(s3.commands).toHaveLength(1);
      const copyInput = s3.commands[0].input;
      expect(copyInput).toEqual({
        Bucket: BUCKET,
        CopySource: `${BUCKET}/raw/${PHOTO_ID}.jpg`,
        Key: `final/${PHOTO_ID}.jpg`,
        MetadataDirective: "REPLACE",
        ContentType: "image/jpeg",
        CacheControl: FINAL_CACHE_CONTROL,
        Metadata: { verdict },
      });

      expect(extractVerdictFromMetadata(copyInput.Metadata)).toBe(verdict);

      expect(ddb.store.get(PHOTO_ID)).toMatchObject({
        photoId: PHOTO_ID,
        status: "done",
        verdict,
        updatedAt: NOW_MS,
      });

      expect(ws.messages).toEqual([
        {
          connectionId: "conn-123",
          payload: {
            status: "done",
            key: `final/${PHOTO_ID}.jpg`,
            verdict,
          },
        },
      ]);
    },
  );

  it("handles URL-encoded S3 event keys without double-encoding CopySource", async () => {
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-enc",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await handler(createS3Event(`raw%2F${PHOTO_ID}.jpg`), undefined, {
      ddbClient: ddb.client,
      s3Client: s3.client,
      wsClient: ws.client,
      sleepFn,
      nowMs: NOW_MS,
    });

    expect(s3.commands).toHaveLength(1);
    expect(s3.commands[0].input.CopySource).toBe(
      `${BUCKET}/raw/${PHOTO_ID}.jpg`,
    );
    expect(s3.commands[0].input.Key).toBe(`final/${PHOTO_ID}.jpg`);
  });

  it("ignores non-raw and invalid keys without touching DynamoDB, S3, WS, or sleep", async () => {
    const ignoredKeys = [
      `final/${PHOTO_ID}.jpg`,
      `work/${PHOTO_ID}.jpg`,
      "assets/hats/santa.png",
      "assets/frames/default/nice.png",
      "raw/not-a-uuid.jpg",
      `raw/${PHOTO_ID.toUpperCase()}.jpg`,
      `raw/${PHOTO_ID}.png`,
      `raw/${PHOTO_ID}/1.jpg`,
      "raw/%ZZ.jpg",
    ];

    const ddb = createInMemoryDdb();
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    for (const key of ignoredKeys) {
      await handler(createS3Event(key), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      });
    }

    expect(ddb.commands).toHaveLength(0);
    expect(s3.commands).toHaveLength(0);
    expect(ws.messages).toHaveLength(0);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it.each<"done" | "error">(["done", "error"])(
    'skips duplicate S3 event when session is already in terminal "%s" state',
    async (terminalStatus) => {
      const initial: StoredSession = {
        photoId: PHOTO_ID,
        connectionId: "conn-dup",
        status: terminalStatus,
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: FUTURE_TTL,
        ...(terminalStatus === "error"
          ? { errorCode: "INTERNAL", error: "Previous failure" }
          : {}),
      };
      const ddb = createInMemoryDdb({ [PHOTO_ID]: initial });
      const s3 = createMockS3();
      const ws = createMockWs();
      const sleepFn = vi.fn(async () => {});

      await handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      });

      expect(ddb.store.get(PHOTO_ID)?.status).toBe(terminalStatus);
      expect(s3.commands).toHaveLength(0);
      expect(ws.messages).toHaveLength(0);
      expect(sleepFn).not.toHaveBeenCalled();
    },
  );

  it("skips cleanly when session item is missing or expired", async () => {
    const expiredId = "b2c3d4e5-f6a7-4b2c-9d3e-4f5a6b7c8d9e";
    const ddb = createInMemoryDdb({
      [expiredId]: {
        photoId: expiredId,
        connectionId: "conn-exp",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: EXPIRED_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
      ddbClient: ddb.client,
      s3Client: s3.client,
      wsClient: ws.client,
      sleepFn,
      nowMs: NOW_MS,
    });
    await handler(createS3Event(`raw/${expiredId}.jpg`), undefined, {
      ddbClient: ddb.client,
      s3Client: s3.client,
      wsClient: ws.client,
      sleepFn,
      nowMs: NOW_MS,
    });

    expect(s3.commands).toHaveLength(0);
    expect(ws.messages).toHaveLength(0);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it("does not send duplicate WS push if a concurrent invocation already marked done", async () => {
    const ddb = createInMemoryDdb(
      {
        [PHOTO_ID]: {
          photoId: PHOTO_ID,
          connectionId: "conn-race",
          status: "connected",
          analysis: SAMPLE_ANALYSIS,
          verdict: "nice",
          ttl: FUTURE_TTL,
        },
      },
      undefined,
      {
        onBeforeUpdate(targetStatus, store) {
          if (targetStatus === "done") {
            const current = store.get(PHOTO_ID);
            if (current) {
              current.status = "done";
            }
          }
        },
      },
    );
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
      ddbClient: ddb.client,
      s3Client: s3.client,
      wsClient: ws.client,
      sleepFn,
      nowMs: NOW_MS,
    });

    expect(s3.commands).toHaveLength(1);
    expect(ws.messages).toHaveLength(0);
  });

  it("ignores S3 events from a different bucket without touching DynamoDB, S3, WS, or sleep", async () => {
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-other-bucket",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await handler(
      createS3Event(`raw/${PHOTO_ID}.jpg`, "other-photobooth-bucket"),
      undefined,
      {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      },
    );

    expect(ddb.commands).toHaveLength(0);
    expect(s3.commands).toHaveLength(0);
    expect(ws.messages).toHaveLength(0);
    expect(sleepFn).not.toHaveBeenCalled();
    expect(ddb.store.get(PHOTO_ID)?.status).toBe("connected");
  });

  it.each<{ label: string; overrides: Partial<StoredSession> }>([
    { label: "missing analysis", overrides: { analysis: undefined } },
    { label: "null analysis", overrides: { analysis: null } },
    { label: "array analysis", overrides: { analysis: [] } },
    { label: "empty object analysis", overrides: { analysis: {} } },
    {
      label: "empty faces array",
      overrides: { analysis: { ...SAMPLE_ANALYSIS, faces: [] } },
    },
    {
      label: "non-positive width",
      overrides: { analysis: { ...SAMPLE_ANALYSIS, width: 0 } },
    },
    {
      label: "non-integer height",
      overrides: { analysis: { ...SAMPLE_ANALYSIS, height: 1200.5 } },
    },
    {
      label: "non-finite smileRatio",
      overrides: { analysis: { ...SAMPLE_ANALYSIS, smileRatio: Number.NaN } },
    },
    { label: "missing verdict", overrides: { verdict: undefined } },
    { label: "invalid verdict", overrides: { verdict: "maybe" } },
  ])(
    "transitions to INVALID_ANALYSIS error without copying or throwing on $label",
    async ({ overrides }) => {
      const ddb = createInMemoryDdb({
        [PHOTO_ID]: {
          photoId: PHOTO_ID,
          connectionId: "conn-invalid",
          status: "connected",
          analysis: SAMPLE_ANALYSIS,
          verdict: "nice",
          ttl: FUTURE_TTL,
          ...overrides,
        },
      });
      const s3 = createMockS3();
      const ws = createMockWs();
      const sleepFn = vi.fn(async () => {});

      await expect(
        handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
          ddbClient: ddb.client,
          s3Client: s3.client,
          wsClient: ws.client,
          sleepFn,
          nowMs: NOW_MS,
        }),
      ).resolves.toBeUndefined();

      expect(ddb.store.get(PHOTO_ID)).toMatchObject({
        status: "error",
        errorCode: "INVALID_ANALYSIS",
        error: "Missing stored analysis or verdict for photo",
      });
      expect(ws.messages).toEqual([
        {
          connectionId: "conn-invalid",
          payload: {
            status: "error",
            code: "INVALID_ANALYSIS",
            message: "Missing stored analysis or verdict for photo",
          },
        },
      ]);
      expect(s3.commands).toHaveLength(0);
      expect(sleepFn).not.toHaveBeenCalled();
    },
  );

  it("does not overwrite INVALID_ANALYSIS when WS notification fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-invalid-ws",
        status: "connected",
        analysis: {},
        verdict: "nice",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs(undefined, new Error("WS 500 during invalid notify"));
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).resolves.toBeUndefined();

    expect(ddb.store.get(PHOTO_ID)).toMatchObject({
      status: "error",
      errorCode: "INVALID_ANALYSIS",
      error: "Missing stored analysis or verdict for photo",
    });
    expect(s3.commands).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves done status and final S3 object when done WS notification throws a non-410 error", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wsError = Object.assign(
      new Error("API Gateway 500 InternalServerError"),
      { $metadata: { httpStatusCode: 500 } },
    );
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-ws500",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs(undefined, wsError);
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).resolves.toBeUndefined();

    expect(s3.commands).toHaveLength(1);
    expect(ddb.store.get(PHOTO_ID)).toMatchObject({
      status: "done",
      verdict: "nice",
    });
    const errorStatusUpdates = ddb.commands.filter(
      (cmd) =>
        cmd.name === "UpdateCommand" &&
        cmd.input.ExpressionAttributeValues?.[":status"] === "error",
    );
    expect(errorStatusUpdates).toHaveLength(0);
    expect(ws.messages).toEqual([
      {
        connectionId: "conn-ws500",
        payload: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
      },
    ]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as Record<
      string,
      unknown
    >;
    expect(logged).toEqual({
      event: "done_notification_failed",
      photoId: PHOTO_ID,
      error: "API Gateway 500 InternalServerError",
    });
  });

  it("transitions to INTERNAL error and notifies kiosk when getSessionItem fails after claim", async () => {
    const ddb = createInMemoryDdb(
      {
        [PHOTO_ID]: {
          photoId: PHOTO_ID,
          connectionId: "conn-get-fail",
          status: "connected",
          analysis: SAMPLE_ANALYSIS,
          verdict: "nice",
          ttl: FUTURE_TTL,
        },
      },
      undefined,
      { failOnGetCall: 1 },
    );
    const s3 = createMockS3();
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).rejects.toThrow("DDB GetItem throttled");

    expect(ddb.store.get(PHOTO_ID)).toMatchObject({
      status: "error",
      errorCode: "INTERNAL",
      error: "DDB GetItem throttled",
    });
    expect(ws.messages).toEqual([
      {
        connectionId: "conn-get-fail",
        payload: {
          status: "error",
          code: "INTERNAL",
          message: "DDB GetItem throttled",
        },
      },
    ]);
    expect(s3.commands).toHaveLength(0);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it("succeeds cleanly when notifyKiosk encounters GoneException", async () => {
    const goneErr = new GoneException({
      message: "Connection is gone",
      $metadata: { httpStatusCode: 410 },
    });
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-gone",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "naughty",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3();
    const ws = createMockWs(undefined, goneErr);
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).resolves.toBeUndefined();

    expect(s3.commands).toHaveLength(1);
    expect(ddb.store.get(PHOTO_ID)?.status).toBe("done");
    expect(ws.messages).toHaveLength(1);
  });

  it("marks INTERNAL error, notifies kiosk, and rethrows on S3 CopyObjectCommand failure", async () => {
    const s3Error = new Error("S3 AccessDenied on CopyObject");
    const ddb = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        connectionId: "conn-fail",
        status: "connected",
        analysis: SAMPLE_ANALYSIS,
        verdict: "nice",
        ttl: FUTURE_TTL,
      },
    });
    const s3 = createMockS3(undefined, s3Error);
    const ws = createMockWs();
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).rejects.toThrow("S3 AccessDenied on CopyObject");

    expect(ddb.store.get(PHOTO_ID)).toMatchObject({
      status: "error",
      errorCode: "INTERNAL",
      error: "S3 AccessDenied on CopyObject",
    });

    expect(ws.messages).toEqual([
      {
        connectionId: "conn-fail",
        payload: {
          status: "error",
          code: "INTERNAL",
          message: "S3 AccessDenied on CopyObject",
        },
      },
    ]);
  });

  it("preserves original S3 error when secondary error reporting fails", async () => {
    const s3Error = new Error("Primary S3 failure");
    const ddb = createInMemoryDdb(
      {
        [PHOTO_ID]: {
          photoId: PHOTO_ID,
          connectionId: "conn-fail2",
          status: "connected",
          analysis: SAMPLE_ANALYSIS,
          verdict: "nice",
          ttl: FUTURE_TTL,
        },
      },
      undefined,
      { failOnTargetStatus: "error" },
    );
    const s3 = createMockS3(undefined, s3Error);
    const ws = createMockWs(undefined, new Error("WS secondary failure"));
    const sleepFn = vi.fn(async () => {});

    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      }),
    ).rejects.toThrow("Primary S3 failure");

    expect(ws.messages).toHaveLength(0);
  });

  it("uses custom STUB_DELAY_MS and defaults to 2000ms", async () => {
    const sleepCalls: number[] = [];
    const sleepFn = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });

    const runWithDelay = async (envDelay: string | undefined) => {
      if (envDelay === undefined) {
        delete process.env.STUB_DELAY_MS;
      } else {
        process.env.STUB_DELAY_MS = envDelay;
      }

      const ddb = createInMemoryDdb({
        [PHOTO_ID]: {
          photoId: PHOTO_ID,
          connectionId: "conn-delay",
          status: "connected",
          analysis: SAMPLE_ANALYSIS,
          verdict: "nice",
          ttl: FUTURE_TTL,
        },
      });
      const s3 = createMockS3();
      const ws = createMockWs();

      await handler(createS3Event(`raw/${PHOTO_ID}.jpg`), undefined, {
        ddbClient: ddb.client,
        s3Client: s3.client,
        wsClient: ws.client,
        sleepFn,
        nowMs: NOW_MS,
      });
    };

    await runWithDelay(undefined);
    await runWithDelay("350");
    await runWithDelay("0");

    expect(sleepCalls).toEqual([2000, 350, 0]);
  });

  it("validates STUB_DELAY_MS and required environment variables at the boundary", async () => {
    expect(parseStubDelayMs(undefined)).toBe(2000);
    expect(parseStubDelayMs("")).toBe(2000);
    expect(parseStubDelayMs("   ")).toBe(2000);
    expect(parseStubDelayMs("0")).toBe(0);
    expect(parseStubDelayMs("1250")).toBe(1250);

    for (const bad of ["-1", "1.5", "abc", "Infinity", "1e3", "99999999999999999999999"]) {
      expect(() => parseStubDelayMs(bad)).toThrow(RangeError);
    }

    delete process.env.BUCKET_NAME;
    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`)),
    ).rejects.toThrow("Missing required environment variable: BUCKET_NAME");

    process.env.BUCKET_NAME = BUCKET;
    delete process.env.TABLE_NAME;
    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`)),
    ).rejects.toThrow("Missing required environment variable: TABLE_NAME");

    process.env.TABLE_NAME = TABLE_NAME;
    delete process.env.WS_ENDPOINT;
    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`)),
    ).rejects.toThrow("Missing required environment variable: WS_ENDPOINT");

    process.env.WS_ENDPOINT = WS_ENDPOINT;
    process.env.STUB_DELAY_MS = "-50";
    await expect(
      handler(createS3Event(`raw/${PHOTO_ID}.jpg`)),
    ).rejects.toThrow(RangeError);
  });
});
