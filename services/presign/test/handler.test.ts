import { describe, it, expect, beforeEach } from "vitest";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import type {
  DdbSendClient,
  Face,
  FaceAnalysis,
  PhotoSessionItem,
} from "../../../shared/lib/types.js";
import {
  handler,
  MAX_BODY_BYTES,
  type PresignEvent,
  type PresignSigner,
} from "../src/index.js";

const VALID_ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const FAKE_URL = "https://s3.amazonaws.com/test-bucket/raw/test.jpg?signed";
const NOW_MS = 1_700_000_000_500;
const NOW_SEC = Math.floor(NOW_MS / 1000);

function makeFace(seed = 0): Face {
  const offset = seed * 0.12345678901234;
  return {
    box: {
      x: 360.12345678901234 + offset,
      y: 262.98765432109876 + offset,
      width: 196.45678901234567,
      height: 250.65432109876543,
    },
    confidence: 0.9912345678901234,
    leftEye: { x: 411.1111111111111 + offset, y: 374.2222222222222 },
    rightEye: { x: 493.3333333333333 + offset, y: 365.4444444444444 },
    nose: { x: 459.5555555555555 + offset, y: 416.6666666666667 },
    mouthLeft: { x: 420.7777777777777 + offset, y: 456.8888888888889 },
    mouthRight: { x: 507.9999999999999 + offset, y: 446.1234567890123 },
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

function makeEvent(
  method: string,
  body?: unknown,
  overrides: Partial<PresignEvent> = {},
): PresignEvent {
  const event: PresignEvent = {
    httpMethod: method,
    headers: {
      "content-type": "application/json",
      ...(overrides.headers || {}),
    },
    body:
      body !== undefined
        ? typeof body === "string"
          ? body
          : JSON.stringify(body)
        : null,
    isBase64Encoded: false,
    requestContext: overrides.requestContext || {},
    ...overrides,
  };
  if (overrides.headers) {
    event.headers = {
      "content-type": "application/json",
      ...overrides.headers,
    };
  }
  return event;
}

function makeV2Event(
  method: string,
  body?: unknown,
  overrides: Partial<PresignEvent> = {},
): PresignEvent {
  return makeEvent(method, body, {
    ...overrides,
    requestContext: {
      http: { method },
      ...(overrides.requestContext || {}),
    },
  });
}

function makeSigner(): PresignSigner {
  return async () => FAKE_URL;
}

interface MockDdbStore {
  client: DdbSendClient;
  items: Map<string, PhotoSessionItem>;
  commands: UpdateCommand[];
}

function makeMockDdb(initialItems: PhotoSessionItem[] = []): MockDdbStore {
  const items = new Map<string, PhotoSessionItem>();
  for (const item of initialItems) {
    items.set(item.photoId, { ...item });
  }
  const commands: UpdateCommand[] = [];

  const client: DdbSendClient = {
    async send(command: unknown) {
      if (!(command instanceof UpdateCommand)) {
        throw new Error("Unexpected DynamoDB command");
      }
      commands.push(command);
      const input = command.input;
      const photoId = input.Key?.photoId as string;
      const existing = items.get(photoId);
      const nowSec = input.ExpressionAttributeValues?.[":nowSec"] as number;
      const expectedStatus = input.ExpressionAttributeValues?.[
        ":connected"
      ] as string;

      if (
        !existing ||
        existing.ttl < nowSec ||
        existing.status !== expectedStatus
      ) {
        throw new ConditionalCheckFailedException({
          $metadata: { httpStatusCode: 400 },
          message: "The conditional request failed",
        });
      }

      items.set(photoId, {
        ...existing,
        analysis: input.ExpressionAttributeValues?.[":analysis"] as FaceAnalysis,
        verdict: input.ExpressionAttributeValues?.[
          ":verdict"
        ] as PhotoSessionItem["verdict"],
        updatedAt: input.ExpressionAttributeValues?.[":updatedAt"] as number,
      });
      return {};
    },
  };

  return { client, items, commands };
}

function makeConnectedItem(
  overrides: Partial<PhotoSessionItem> = {},
): PhotoSessionItem {
  return {
    photoId: VALID_ID,
    connectionId: "conn-123",
    status: "connected",
    ttl: NOW_SEC + 3600,
    ...overrides,
  };
}

describe("presign handler", () => {
  let ddb: MockDdbStore;

  beforeEach(() => {
    process.env.BUCKET_NAME = "test-bucket";
    process.env.TABLE_NAME = "test-sessions-table";
    delete process.env.ALLOWED_ORIGIN;
    ddb = makeMockDdb([makeConnectedItem()]);
  });

  it("returns signed URL and derived verdict for valid POST request", async () => {
    const result = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );

    expect(result.statusCode).toBe(200);
    expect(result.headers["Cache-Control"]).toBe("no-store");
    const body = JSON.parse(result.body);
    expect(body).toEqual({
      uploadUrl: FAKE_URL,
      key: `raw/${VALID_ID}.jpg`,
      verdict: "nice",
      expiresIn: 180,
      headers: { "Content-Type": "image/jpeg" },
    });

    expect(ddb.commands).toHaveLength(1);
    const cmdInput = ddb.commands[0].input;
    expect(cmdInput.TableName).toBe("test-sessions-table");
    expect(cmdInput.Key).toEqual({ photoId: VALID_ID });
    expect(cmdInput.ConditionExpression).toBe(
      "attribute_exists(photoId) AND #ttl >= :nowSec AND #status = :connected",
    );
    expect(cmdInput.UpdateExpression).toBe(
      "SET #analysis = :analysis, #verdict = :verdict, #updatedAt = :updatedAt",
    );
    expect(cmdInput.ExpressionAttributeValues?.[":nowSec"]).toBe(NOW_SEC);
    expect(cmdInput.ExpressionAttributeValues?.[":connected"]).toBe("connected");
    expect(cmdInput.ExpressionAttributeValues?.[":verdict"]).toBe("nice");
    expect(cmdInput.ExpressionAttributeValues?.[":updatedAt"]).toBe(NOW_MS);

    const saved = ddb.items.get(VALID_ID);
    expect(saved?.verdict).toBe("nice");
    expect(saved?.updatedAt).toBe(NOW_MS);
    expect(saved?.analysis?.faces).toHaveLength(1);
  });

  it("derives naughty verdict when smileRatio is below 0.72 and supports custom verdictFn", async () => {
    const naughtyRes = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis({ smileRatio: 0.45 }),
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );

    expect(naughtyRes.statusCode).toBe(200);
    expect(JSON.parse(naughtyRes.body).verdict).toBe("naughty");
    expect(ddb.items.get(VALID_ID)?.verdict).toBe("naughty");

    const customRes = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis({ smileRatio: 0.45 }),
      }),
      {},
      {
        signer: makeSigner(),
        ddbClient: ddb.client,
        nowMs: NOW_MS + 1000,
        verdictFn: () => "nice",
      },
    );
    expect(customRes.statusCode).toBe(200);
    expect(JSON.parse(customRes.body).verdict).toBe("nice");
  });

  it("generates valid signed URL using real S3Client with content-type and host and no checksum params", async () => {
    const s3 = new S3Client({
      region: "us-east-1",
      credentials: {
        accessKeyId: "mockKeyId",
        secretAccessKey: "mockSecretKey",
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
    });

    const result = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { s3, ddbClient: ddb.client, nowMs: NOW_MS },
    );

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    const parsedUrl = new URL(body.uploadUrl);

    expect(parsedUrl.hostname).toBe("test-bucket.s3.us-east-1.amazonaws.com");
    expect(parsedUrl.pathname).toBe(`/raw/${VALID_ID}.jpg`);
    expect(parsedUrl.searchParams.get("X-Amz-Expires")).toBe("180");

    const signedHeaders = (
      parsedUrl.searchParams.get("X-Amz-SignedHeaders") || ""
    ).split(";");
    expect(signedHeaders).toContain("content-type");
    expect(signedHeaders).toContain("host");

    for (const paramKey of parsedUrl.searchParams.keys()) {
      expect(paramKey.toLowerCase()).not.toMatch(/^x-amz-checksum-/);
    }
    expect(parsedUrl.searchParams.get("x-amz-sdk-checksum-algorithm")).toBeNull();
  });

  it("supports HTTP API v2 payload format", async () => {
    const result = await handler(
      makeV2Event("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(result.statusCode).toBe(200);
  });

  it("rejects non-POST methods with 405 and { code, message }", async () => {
    for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
      const result = await handler(
        makeEvent(method, {}),
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(result.statusCode).toBe(405);
      expect(result.headers.Allow).toBe("POST, OPTIONS");
      const parsed = JSON.parse(result.body);
      expect(parsed.code).toBe("INVALID_ANALYSIS");
      expect(typeof parsed.message).toBe("string");
      expect(parsed.error).toBeUndefined();
    }
  });

  it("responds to OPTIONS with 204 and matching CORS headers", async () => {
    process.env.ALLOWED_ORIGIN = "https://kiosk.example.com";
    const result = await handler(
      makeEvent("OPTIONS", null, {
        headers: { origin: "https://kiosk.example.com" },
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(result.statusCode).toBe(204);
    expect(result.headers["Access-Control-Allow-Origin"]).toBe(
      "https://kiosk.example.com",
    );
    expect(result.headers.Vary).toBe("Origin");
  });

  it("validates Content-Type header with charset support and 415 rejections", async () => {
    const withCharset = await handler(
      makeEvent(
        "POST",
        { photoId: VALID_ID, analysis: makeAnalysis() },
        { headers: { "content-type": "application/json; charset=utf-8" } },
      ),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(withCharset.statusCode).toBe(200);

    for (const badType of ["application/jsonp", "text/plain"]) {
      const res = await handler(
        makeEvent(
          "POST",
          { photoId: VALID_ID, analysis: makeAnalysis() },
          { headers: { "content-type": badType } },
        ),
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(res.statusCode).toBe(415);
      const parsed = JSON.parse(res.body);
      expect(parsed.code).toBe("INVALID_ANALYSIS");
      expect(typeof parsed.message).toBe("string");
    }
  });

  it("accepts 10-face and 20-face full-precision IEEE-754 payloads under 32 KB", async () => {
    for (const count of [10, 20]) {
      const payload = {
        photoId: VALID_ID,
        analysis: makeAnalysis({
          faces: Array.from({ length: count }, (_, i) => makeFace(i)),
        }),
      };
      const serialized = JSON.stringify(payload);
      expect(Buffer.byteLength(serialized, "utf-8")).toBeLessThan(
        MAX_BODY_BYTES,
      );

      const res = await handler(
        makeEvent("POST", serialized),
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(res.statusCode).toBe(200);
      expect(ddb.items.get(VALID_ID)?.analysis?.faces).toHaveLength(count);
    }
  });

  it("rejects raw and base64 bodies exceeding 32768 bytes with 413", async () => {
    const oversizedRaw = JSON.stringify({
      photoId: VALID_ID,
      analysis: makeAnalysis(),
      padding: "x".repeat(MAX_BODY_BYTES),
    });
    expect(Buffer.byteLength(oversizedRaw, "utf-8")).toBeGreaterThan(
      MAX_BODY_BYTES,
    );

    const rawRes = await handler(
      makeEvent("POST", oversizedRaw),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(rawRes.statusCode).toBe(413);
    expect(JSON.parse(rawRes.body).code).toBe("INVALID_ANALYSIS");

    const encodedOversized = Buffer.from(oversizedRaw, "utf-8").toString(
      "base64",
    );
    const b64Res = await handler(
      {
        httpMethod: "POST",
        headers: { "content-type": "application/json" },
        body: encodedOversized,
        isBase64Encoded: true,
      },
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(b64Res.statusCode).toBe(413);
    expect(JSON.parse(b64Res.body).code).toBe("INVALID_ANALYSIS");
  });

  it("handles valid base64 body and rejects malformed base64 or JSON with 400", async () => {
    const validEncoded = Buffer.from(
      JSON.stringify({ photoId: VALID_ID, analysis: makeAnalysis() }),
      "utf-8",
    ).toString("base64");
    const okRes = await handler(
      {
        httpMethod: "POST",
        headers: { "content-type": "application/json" },
        body: validEncoded,
        isBase64Encoded: true,
      },
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(okRes.statusCode).toBe(200);

    const invalidBodies: PresignEvent[] = [
      makeEvent("POST", "not valid json"),
      makeEvent("POST", undefined),
      makeEvent("POST", JSON.stringify([{ photoId: VALID_ID }])),
      {
        httpMethod: "POST",
        headers: { "content-type": "application/json" },
        body: "eyJwaG90b0lkIjoi...bad!@#",
        isBase64Encoded: true,
      },
      {
        httpMethod: "POST",
        headers: { "content-type": "application/json" },
        body: "YWJj===",
        isBase64Encoded: true,
      },
      {
        httpMethod: "POST",
        headers: { "content-type": "application/json" },
        body: Buffer.from("not json").toString("base64"),
        isBase64Encoded: true,
      },
    ];

    for (const evt of invalidBodies) {
      const res = await handler(
        evt,
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe("INVALID_ANALYSIS");
    }
  });

  it("rejects unknown fields, invalid photoId, invalid expiresIn, and invalid analysis", async () => {
    const unknownField = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis(),
        evil: "data",
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(unknownField.statusCode).toBe(400);
    expect(JSON.parse(unknownField.body).code).toBe("INVALID_ANALYSIS");

    for (const badId of [
      undefined,
      "bad-id",
      "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      VALID_ID.toUpperCase(),
      ` ${VALID_ID} `,
      "../../../etc/passwd",
      "..%2F..%2Fetc",
    ]) {
      const res = await handler(
        makeEvent("POST", { photoId: badId, analysis: makeAnalysis() }),
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body)).toEqual({
        code: "INVALID_ANALYSIS",
        message: "Invalid photoId",
      });
    }

    for (const badExp of [10, 59, 301, 999, 120.5, "120", null]) {
      const res = await handler(
        makeEvent("POST", {
          photoId: VALID_ID,
          analysis: makeAnalysis(),
          expiresIn: badExp,
        }),
        {},
        { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
      );
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe("INVALID_ANALYSIS");
    }

    const okExp = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis(),
        expiresIn: 120,
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(okExp.statusCode).toBe(200);
    expect(JSON.parse(okExp.body).expiresIn).toBe(120);

    const noFace = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis({ faces: [] }),
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(noFace.statusCode).toBe(400);
    expect(JSON.parse(noFace.body)).toEqual({
      code: "NO_FACE",
      message: "Analysis must contain at least one face",
    });

    const missingAnalysis = await handler(
      makeEvent("POST", { photoId: VALID_ID }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(missingAnalysis.statusCode).toBe(400);
    expect(JSON.parse(missingAnalysis.body).code).toBe("INVALID_ANALYSIS");
  });

  it("allows presign retry while status is still connected and strips extra analysis keys", async () => {
    const first = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: { ...makeAnalysis({ smileRatio: 0.3 }), injected: "ignore" },
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body).verdict).toBe("naughty");
    expect(
      (ddb.items.get(VALID_ID)?.analysis as unknown as Record<string, unknown>)
        .injected,
    ).toBeUndefined();

    const retry = await handler(
      makeEvent("POST", {
        photoId: VALID_ID,
        analysis: makeAnalysis({ smileRatio: 1.1 }),
      }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS + 5000 },
    );
    expect(retry.statusCode).toBe(200);
    expect(JSON.parse(retry.body).verdict).toBe("nice");
    expect(ddb.items.get(VALID_ID)?.verdict).toBe("nice");
    expect(ddb.items.get(VALID_ID)?.updatedAt).toBe(NOW_MS + 5000);
  });

  it("accepts exact TTL boundary ttl === nowSec and rejects missing, expired, or non-connected sessions", async () => {
    const boundaryDdb = makeMockDdb([makeConnectedItem({ ttl: NOW_SEC })]);
    const boundaryRes = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: boundaryDdb.client, nowMs: NOW_MS },
    );
    expect(boundaryRes.statusCode).toBe(200);

    const rejectedStores: MockDdbStore[] = [
      makeMockDdb([]),
      makeMockDdb([makeConnectedItem({ ttl: NOW_SEC - 1 })]),
      makeMockDdb([makeConnectedItem({ status: "processing" })]),
      makeMockDdb([makeConnectedItem({ status: "done" })]),
      makeMockDdb([makeConnectedItem({ status: "error" })]),
    ];

    for (const store of rejectedStores) {
      let signerCalled = false;
      const res = await handler(
        makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
        {},
        {
          ddbClient: store.client,
          nowMs: NOW_MS,
          signer: async () => {
            signerCalled = true;
            return FAKE_URL;
          },
        },
      );
      expect(res.statusCode).toBe(400);
      expect(signerCalled).toBe(false);
      expect(JSON.parse(res.body)).toEqual({
        code: "INVALID_ANALYSIS",
        message:
          "Photo session does not exist, has expired, or is no longer accepting uploads",
      });
    }
  });

  it("returns 500 INTERNAL when env vars are missing, DynamoDB fails unexpectedly, or signer fails", async () => {
    delete process.env.BUCKET_NAME;
    const noBucket = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(noBucket.statusCode).toBe(500);
    expect(JSON.parse(noBucket.body)).toEqual({
      code: "INTERNAL",
      message: "Server configuration error",
    });

    process.env.BUCKET_NAME = "test-bucket";
    delete process.env.TABLE_NAME;
    const noTable = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(noTable.statusCode).toBe(500);
    expect(JSON.parse(noTable.body)).toEqual({
      code: "INTERNAL",
      message: "Server configuration error",
    });

    process.env.TABLE_NAME = "test-sessions-table";
    const failingDdb: DdbSendClient = {
      async send() {
        const err = new Error("Throughput exceeded");
        err.name = "ProvisionedThroughputExceededException";
        throw err;
      },
    };
    const ddbFail = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      { signer: makeSigner(), ddbClient: failingDdb, nowMs: NOW_MS },
    );
    expect(ddbFail.statusCode).toBe(500);
    expect(JSON.parse(ddbFail.body)).toEqual({
      code: "INTERNAL",
      message: "Failed to save analysis",
    });

    const signFail = await handler(
      makeEvent("POST", { photoId: VALID_ID, analysis: makeAnalysis() }),
      {},
      {
        ddbClient: ddb.client,
        nowMs: NOW_MS,
        signer: async () => {
          throw new Error("signing failed");
        },
      },
    );
    expect(signFail.statusCode).toBe(500);
    expect(JSON.parse(signFail.body)).toEqual({
      code: "INTERNAL",
      message: "Failed to generate upload URL",
    });
  });

  it("applies CORS headers only when origin matches ALLOWED_ORIGIN", async () => {
    process.env.ALLOWED_ORIGIN = "https://kiosk.example.com";

    const matching = await handler(
      makeEvent(
        "POST",
        { photoId: VALID_ID, analysis: makeAnalysis() },
        { headers: { origin: "https://kiosk.example.com" } },
      ),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(matching.headers["Access-Control-Allow-Origin"]).toBe(
      "https://kiosk.example.com",
    );
    expect(matching.headers.Vary).toBe("Origin");

    const nonMatching = await handler(
      makeEvent(
        "POST",
        { photoId: VALID_ID, analysis: makeAnalysis() },
        { headers: { origin: "https://evil.example.com" } },
      ),
      {},
      { signer: makeSigner(), ddbClient: ddb.client, nowMs: NOW_MS },
    );
    expect(nonMatching.headers["Access-Control-Allow-Origin"]).toBeUndefined();
  });
});
