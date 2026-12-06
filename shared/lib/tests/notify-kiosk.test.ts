import {
  GoneException,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { readFileSync } from "node:fs";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  ErrorCode,
  Face,
  FaceAnalysis,
  KioskMessage,
  PhotoStatus,
  PresignErrorCode,
  PresignRequest,
  PresignResponse,
  ResumeRequest,
  ShotIndex,
  ShotKey,
} from "../../contracts.js";
import type { Face as GeometryFace } from "../../hat-math/types.js";
import type {
  FaceAnalysis as BackendAnalysis,
  KioskMessage as BackendMessage,
  LegacyKioskMessage,
  ThreeShotSessionItem,
} from "../types.js";
import {
  getWebSocketClient,
  normalizeWsEndpoint,
  notifyKiosk,
  resetWebSocketClient,
  type DdbSendClient,
  type PhotoSessionItem,
  type WsSendClient,
} from "../index.js";

const TABLE = "arcus-photobooth-sessions-test";
const PHOTO_ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const WS_ENDPOINT = "wss://abc123.execute-api.us-east-1.amazonaws.com/dev/";

function createDdbStub(
  getItem: () => PhotoSessionItem | undefined,
): DdbSendClient {
  return {
    async send(command: unknown) {
      if (command instanceof GetCommand) {
        const item = getItem();
        return item ? { Item: structuredClone(item) } : {};
      }
      throw new Error("Unexpected DynamoDB command");
    },
  };
}

describe("three-capture public contracts", () => {
  it("reuses canonical geometry, analysis, status and backend message types", () => {
    expectTypeOf<Face>().toEqualTypeOf<GeometryFace>();
    expectTypeOf<FaceAnalysis>().toEqualTypeOf<BackendAnalysis>();
    expectTypeOf<PhotoStatus>().toEqualTypeOf<"connected" | "processing" | "done" | "error">();
    expectTypeOf<KioskMessage>().toEqualTypeOf<BackendMessage>();
    expectTypeOf<ShotIndex>().toEqualTypeOf<1 | 2 | 3>();
    expectTypeOf<ShotKey>().toEqualTypeOf<"1" | "2" | "3">();
    expectTypeOf<PresignRequest["index"]>().toEqualTypeOf<ShotIndex>();
    expectTypeOf<PresignRequest["analysis"]>().toEqualTypeOf<FaceAnalysis>();
    expectTypeOf<ResumeRequest>().toEqualTypeOf<{ action: "resume"; photoId: string }>();
  });

  it("requires schema 2 on public messages without removing the legacy protocol", () => {
    expectTypeOf<KioskMessage["schemaVersion"]>().toEqualTypeOf<2>();
    expectTypeOf<LegacyKioskMessage>().not.toMatchTypeOf<KioskMessage>();
    const done: KioskMessage = {
      schemaVersion: 2, status: "done", key: `final/${PHOTO_ID}.jpg`, verdict: "nice",
    };
    const error: KioskMessage = {
      schemaVersion: 2, status: "error", code: "INVALID_ANALYSIS", message: "Invalid capture",
    };
    expect(JSON.parse(JSON.stringify(done)).schemaVersion).toBe(2);
    expect(JSON.parse(JSON.stringify(error)).schemaVersion).toBe(2);
    expectTypeOf<Exclude<PresignErrorCode, ErrorCode>>()
      .toEqualTypeOf<"ANALYSIS_CONFLICT" | "SESSION_UNAVAILABLE">();
    expectTypeOf<Extract<KioskMessage, { status: "error" }>["code"]>()
      .toEqualTypeOf<ErrorCode>();
  });

  it("requires conditional-upload headers and permits omission of early verdicts", () => {
    expectTypeOf<PresignResponse["headers"]>().toEqualTypeOf<{
      "Content-Type": "image/jpeg";
      "If-None-Match": "*";
    }>();
    const payload: PresignResponse = {
      uploadUrl: "https://example.invalid/upload",
      key: `raw/${PHOTO_ID}/1.jpg`,
      expiresIn: 180,
      headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
    };
    expect(payload).not.toHaveProperty("verdict");
  });

  it("separates required schema-2 session data from legacy top-level analysis", () => {
    expectTypeOf<ThreeShotSessionItem["schemaVersion"]>().toEqualTypeOf<2>();
    expectTypeOf<ThreeShotSessionItem["eventId"]>().toEqualTypeOf<string>();
    expectTypeOf<ThreeShotSessionItem["analysis"]>().toEqualTypeOf<undefined>();
    expectTypeOf<ThreeShotSessionItem["receivedShots"]>()
      .toEqualTypeOf<Set<ShotKey> | undefined>();
    const session: ThreeShotSessionItem = {
      schemaVersion: 2, photoId: PHOTO_ID, eventId: "default",
      status: "connected", ttl: 1_800_000_000, shots: {},
    };
    expect(session).not.toHaveProperty("receivedShots");
    expect(session).not.toHaveProperty("analysis");
  });

  it("erases the public entry point without importing backend or Node runtimes", () => {
    const source = readFileSync(new URL("../../contracts.ts", import.meta.url), "utf8");
    const compiled = transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.ESNext,
        target: ScriptTarget.ES2022,
        removeComments: true,
        verbatimModuleSyntax: true,
      },
      reportDiagnostics: true,
    });
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.outputText.trim()).toBe("export {};");
  });
});

describe("notify-kiosk", () => {
  describe("normalizeWsEndpoint", () => {
    it("trims whitespace, converts wss:// to https://, and strips trailing slashes", () => {
      expect(
        normalizeWsEndpoint(
          "  wss://abc123.execute-api.us-east-1.amazonaws.com/dev///  ",
        ),
      ).toBe("https://abc123.execute-api.us-east-1.amazonaws.com/dev");

      expect(
        normalizeWsEndpoint(
          "WSS://abc123.execute-api.us-east-1.amazonaws.com/prod/",
        ),
      ).toBe("https://abc123.execute-api.us-east-1.amazonaws.com/prod");

      expect(
        normalizeWsEndpoint(
          "https://abc123.execute-api.us-east-1.amazonaws.com/dev/",
        ),
      ).toBe("https://abc123.execute-api.us-east-1.amazonaws.com/dev");

      expect(normalizeWsEndpoint("http://localhost:3001/dev/")).toBe(
        "http://localhost:3001/dev",
      );
    });

    it("rejects blank, non-URL, and non-http(s)/wss endpoints", () => {
      const invalid = [
        "",
        "   ",
        "not-a-url",
        "ws://localhost:3001/dev",
        "ftp://example.com/dev",
        "file:///tmp/socket",
        "javascript:alert(1)",
      ];

      for (const endpoint of invalid) {
        expect(() => normalizeWsEndpoint(endpoint)).toThrow(RangeError);
      }
    });
  });

  describe("getWebSocketClient", () => {
    it("reuses singleton for normalized equivalent endpoints and rebuilds on change or reset", () => {
      resetWebSocketClient();
      const c1 = getWebSocketClient(
        "wss://abc123.execute-api.us-east-1.amazonaws.com/dev/",
      );
      const c2 = getWebSocketClient(
        "https://abc123.execute-api.us-east-1.amazonaws.com/dev",
      );
      expect(c1).toBe(c2);

      const c3 = getWebSocketClient(
        "https://abc123.execute-api.us-east-1.amazonaws.com/prod",
      );
      expect(c3).not.toBe(c1);

      resetWebSocketClient();
      const c4 = getWebSocketClient(
        "https://abc123.execute-api.us-east-1.amazonaws.com/prod",
      );
      expect(c4).not.toBe(c3);
      resetWebSocketClient();
    });
  });

  describe("notifyKiosk", () => {
    it.each(["done", "error"] as const)("preserves schemaVersion on durable %s messages", async (status) => {
      const message: KioskMessage = status === "done"
        ? { schemaVersion: 2, status, key: `final/${PHOTO_ID}.jpg`, verdict: "nice" }
        : { schemaVersion: 2, status, code: "NO_FACE", message: "No usable faces" };
      const session: ThreeShotSessionItem = {
        schemaVersion: 2, photoId: PHOTO_ID, eventId: "default", shots: {}, status,
        connectionId: "latest", ttl: 1800000000, verdict: "nice", finalKey: `final/${PHOTO_ID}.jpg`,
        errorCode: "NO_FACE", error: "No usable faces",
      };
      const sent: PostToConnectionCommand[] = [];
      const options = {
        tableName: TABLE, wsEndpoint: WS_ENDPOINT, photoId: PHOTO_ID, message,
        nowMs: 1700000000000, ddbClient: createDdbStub(() => session),
        wsClient: { async send(command: PostToConnectionCommand) { sent.push(command); return {}; } },
      };
      await notifyKiosk(options);
      expect(JSON.parse(Buffer.from(sent[0].input.Data as Uint8Array).toString())).toEqual(message);
      const { schemaVersion: _, ...legacy } = message;
      await expect(notifyKiosk({ ...options, message: legacy })).rejects.toThrow("durable versioned");
      expect(sent).toHaveLength(1);
    });

    it("does not deliver schema-2 results to a superseded resume connection or expired session", async () => {
      const session: ThreeShotSessionItem = {
        schemaVersion: 2, photoId: PHOTO_ID, eventId: "default", shots: {}, status: "done",
        connectionId: "new", ttl: 1700000001, verdict: "nice", finalKey: `final/${PHOTO_ID}.jpg`,
      };
      const options = {
        tableName: TABLE, wsEndpoint: WS_ENDPOINT, photoId: PHOTO_ID,
        message: { schemaVersion: 2 as const, status: "done" as const, key: session.finalKey!, verdict: "nice" as const },
        ddbClient: createDdbStub(() => session),
        wsClient: { async send() { throw new Error("Must not send"); } },
      };
      expect(await notifyKiosk({ ...options, nowMs: 1700000000000, expectedConnectionId: "old" }))
        .toEqual({ delivered: false, reason: "no_connection" });
      expect(await notifyKiosk({ ...options, nowMs: 1700000001000 }))
        .toEqual({ delivered: false, reason: "no_connection" });
    });

    it("delivers done message with verdict to the active connectionId", async () => {
      const sent: PostToConnectionCommand[] = [];
      const ddbClient = createDdbStub(() => ({
        photoId: PHOTO_ID,
        connectionId: "conn-done-1",
        status: "done",
        verdict: "nice",
        ttl: 1_800_000_000,
      }));
      const wsClient: WsSendClient = {
        async send(command: unknown) {
          if (!(command instanceof PostToConnectionCommand)) {
            throw new Error("Expected PostToConnectionCommand");
          }
          sent.push(command);
          return {};
        },
      };

      const result = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
        ddbClient,
        wsClient,
      });

      expect(result).toEqual({ delivered: true, connectionId: "conn-done-1" });
      expect(sent).toHaveLength(1);
      expect(sent[0].input.ConnectionId).toBe("conn-done-1");
      expect(
        JSON.parse(Buffer.from(sent[0].input.Data as Uint8Array).toString("utf8")),
      ).toEqual({
        status: "done",
        key: `final/${PHOTO_ID}.jpg`,
        verdict: "nice",
      });
    });

    it("delivers error message with canonical code and message", async () => {
      const sent: PostToConnectionCommand[] = [];
      const ddbClient = createDdbStub(() => ({
        photoId: PHOTO_ID,
        connectionId: "conn-err-1",
        status: "error",
        ttl: 1_800_000_000,
      }));
      const wsClient: WsSendClient = {
        async send(command: unknown) {
          sent.push(command as PostToConnectionCommand);
          return {};
        },
      };

      const result = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "error",
          code: "INVALID_ANALYSIS",
          message: "Face landmarks out of bounds",
        },
        ddbClient,
        wsClient,
      });

      expect(result).toEqual({ delivered: true, connectionId: "conn-err-1" });
      expect(
        JSON.parse(Buffer.from(sent[0].input.Data as Uint8Array).toString("utf8")),
      ).toEqual({
        status: "error",
        code: "INVALID_ANALYSIS",
        message: "Face landmarks out of bounds",
      });
    });

    it("reads the session with ConsistentRead: true before posting to the connection", async () => {
      const getCommands: GetCommand[] = [];
      const ddbClient: DdbSendClient = {
        async send(command: unknown) {
          if (command instanceof GetCommand) {
            getCommands.push(command);
            return {
              Item: {
                photoId: PHOTO_ID,
                connectionId: "conn-consistent-1",
                status: "done",
                verdict: "nice",
                ttl: 1_800_000_000,
              },
            };
          }
          throw new Error("Unexpected DynamoDB command");
        },
      };
      const wsClient: WsSendClient = {
        async send() {
          return {};
        },
      };

      const result = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
        ddbClient,
        wsClient,
      });

      expect(result).toEqual({
        delivered: true,
        connectionId: "conn-consistent-1",
      });
      expect(getCommands).toHaveLength(1);
      expect(getCommands[0].input).toEqual({
        TableName: TABLE,
        Key: { photoId: PHOTO_ID },
        ConsistentRead: true,
      });
    });

    it("reads the latest connectionId on each send to support mid-flight kiosk reconnects", async () => {
      let activeSession: PhotoSessionItem = {
        photoId: PHOTO_ID,
        connectionId: "conn-before-reconnect",
        status: "processing",
        ttl: 1_800_000_000,
      };
      const targetConnections: string[] = [];

      const ddbClient = createDdbStub(() => activeSession);
      const wsClient: WsSendClient = {
        async send(command: unknown) {
          const post = command as PostToConnectionCommand;
          targetConnections.push(post.input.ConnectionId ?? "");
          return {};
        },
      };

      activeSession = {
        ...activeSession,
        connectionId: "conn-after-reconnect",
      };

      const first = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "naughty",
        },
        ddbClient,
        wsClient,
      });

      activeSession = {
        ...activeSession,
        connectionId: "conn-second-reconnect",
      };

      const second = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "naughty",
        },
        ddbClient,
        wsClient,
      });

      expect(first).toEqual({
        delivered: true,
        connectionId: "conn-after-reconnect",
      });
      expect(second).toEqual({
        delivered: true,
        connectionId: "conn-second-reconnect",
      });
      expect(targetConnections).toEqual([
        "conn-after-reconnect",
        "conn-second-reconnect",
      ]);
    });

    it("returns no_connection without posting when item or connectionId is missing", async () => {
      let wsCalled = false;
      const wsClient: WsSendClient = {
        async send() {
          wsCalled = true;
          return {};
        },
      };

      const missingItem = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
        ddbClient: createDdbStub(() => undefined),
        wsClient,
      });

      const missingConn = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
        ddbClient: createDdbStub(() => ({
          photoId: PHOTO_ID,
          status: "done",
          ttl: 1_800_000_000,
        })),
        wsClient,
      });

      const blankConn = await notifyKiosk({
        tableName: TABLE,
        wsEndpoint: WS_ENDPOINT,
        photoId: PHOTO_ID,
        message: {
          status: "done",
          key: `final/${PHOTO_ID}.jpg`,
          verdict: "nice",
        },
        ddbClient: createDdbStub(() => ({
          photoId: PHOTO_ID,
          connectionId: "   ",
          status: "done",
          ttl: 1_800_000_000,
        })),
        wsClient,
      });

      expect(missingItem).toEqual({ delivered: false, reason: "no_connection" });
      expect(missingConn).toEqual({ delivered: false, reason: "no_connection" });
      expect(blankConn).toEqual({ delivered: false, reason: "no_connection" });
      expect(wsCalled).toBe(false);
    });

    it("returns gone on GoneException instance, name match, and 410 metadata", async () => {
      const ddbClient = createDdbStub(() => ({
        photoId: PHOTO_ID,
        connectionId: "conn-stale",
        status: "done",
        ttl: 1_800_000_000,
      }));

      const goneErrors: unknown[] = [
        new GoneException({
          message: "Connection is gone",
          $metadata: { httpStatusCode: 410 },
        }),
        Object.assign(new Error("Gone"), { name: "GoneException" }),
        Object.assign(new Error("HTTP 410"), {
          $metadata: { httpStatusCode: 410 },
        }),
      ];

      for (const err of goneErrors) {
        const wsClient: WsSendClient = {
          async send() {
            throw err;
          },
        };

        const result = await notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: {
            status: "done",
            key: `final/${PHOTO_ID}.jpg`,
            verdict: "nice",
          },
          ddbClient,
          wsClient,
        });

        expect(result).toEqual({ delivered: false, reason: "gone" });
      }
    });

    it("rethrows non-410 WebSocket errors", async () => {
      const serverError = Object.assign(new Error("Internal Server Error"), {
        name: "InternalServerErrorException",
        $metadata: { httpStatusCode: 500 },
      });

      const ddbClient = createDdbStub(() => ({
        photoId: PHOTO_ID,
        connectionId: "conn-active",
        status: "done",
        ttl: 1_800_000_000,
      }));
      const wsClient: WsSendClient = {
        async send() {
          throw serverError;
        },
      };

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: {
            status: "done",
            key: `final/${PHOTO_ID}.jpg`,
            verdict: "nice",
          },
          ddbClient,
          wsClient,
        }),
      ).rejects.toBe(serverError);
    });

    it("validates boundary inputs before calling DynamoDB or WebSocket", async () => {
      let called = false;
      const ddbClient: DdbSendClient = {
        async send() {
          called = true;
          return {};
        },
      };
      const wsClient: WsSendClient = {
        async send() {
          called = true;
          return {};
        },
      };

      await expect(
        notifyKiosk({
          tableName: "",
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: { status: "done", key: `final/${PHOTO_ID}.jpg`, verdict: "nice" },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: "ftp://invalid",
          photoId: PHOTO_ID,
          message: { status: "done", key: `final/${PHOTO_ID}.jpg`, verdict: "nice" },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: "invalid-id",
          message: { status: "done", key: `final/${PHOTO_ID}.jpg`, verdict: "nice" },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: { status: "done", key: " ", verdict: "nice" },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: { status: "done", key: `final/${PHOTO_ID}.jpg`, verdict: "other" as never },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: { status: "error", code: "BAD" as never, message: "Oops" },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      await expect(
        notifyKiosk({
          tableName: TABLE,
          wsEndpoint: WS_ENDPOINT,
          photoId: PHOTO_ID,
          message: { status: "error", code: "INTERNAL", message: "  " },
          ddbClient,
          wsClient,
        }),
      ).rejects.toThrow(RangeError);

      expect(called).toBe(false);
    });
  });
});
