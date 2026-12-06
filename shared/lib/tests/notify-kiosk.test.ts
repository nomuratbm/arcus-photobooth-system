import {
  GoneException,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { describe, expect, it } from "vitest";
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
