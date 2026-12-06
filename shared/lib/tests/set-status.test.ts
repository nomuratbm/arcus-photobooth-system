import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_PREVIOUS_STATUSES,
  getDynamoDBDocumentClient,
  getSessionItem,
  isConditionalCheckFailedError,
  resetDynamoDBClient,
  setStatus,
  type AwsSendClient,
  type DdbSendClient,
  type PhotoSessionItem,
  type PhotoStatus,
  type S3SendClient,
  type SetStatusTransition,
} from "../index.js";

const TABLE = "arcus-photobooth-sessions-test";
const PHOTO_ID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
const NOW_MS = 1_700_000_000_500;
const NOW_SEC = Math.floor(NOW_MS / 1000);

type StoredItem = Record<string, unknown>;

function toRawAttributeValues(item: StoredItem): Record<string, { S?: string; N?: string }> {
  const out: Record<string, { S?: string; N?: string }> = {};
  for (const [key, value] of Object.entries(item)) {
    if (typeof value === "string") {
      out[key] = { S: value };
    } else if (typeof value === "number") {
      out[key] = { N: String(value) };
    }
  }
  return out;
}

function createInMemoryDdb(
  initial: Record<string, StoredItem> = {},
  options: { rawConditionalItem?: boolean } = {},
): { client: DdbSendClient; store: Map<string, StoredItem> } {
  const store = new Map<string, StoredItem>(
    Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]),
  );

  const client: DdbSendClient = {
    async send(command: unknown): Promise<unknown> {
      if (command instanceof GetCommand) {
        const key = command.input.Key?.photoId;
        if (typeof key !== "string") {
          throw new Error("Missing photoId key in GetCommand");
        }
        const item = store.get(key);
        return item ? { Item: structuredClone(item) } : {};
      }

      if (command instanceof UpdateCommand) {
        const {
          Key,
          ConditionExpression,
          UpdateExpression,
          ExpressionAttributeNames = {},
          ExpressionAttributeValues = {},
          ReturnValuesOnConditionCheckFailure,
        } = command.input;

        const photoId = Key?.photoId;
        if (typeof photoId !== "string") {
          throw new Error("Missing photoId key in UpdateCommand");
        }

        const combined = `${ConditionExpression ?? ""} ${UpdateExpression ?? ""}`;
        for (const nameKey of Object.keys(ExpressionAttributeNames)) {
          if (!combined.includes(nameKey)) {
            throw new Error(`Unused ExpressionAttributeName: ${nameKey}`);
          }
        }
        for (const valKey of Object.keys(ExpressionAttributeValues)) {
          if (!combined.includes(valKey)) {
            throw new Error(`Unused ExpressionAttributeValue: ${valKey}`);
          }
        }

        const resolveName = (token: string): string =>
          token.startsWith("#")
            ? (ExpressionAttributeNames[token] ??
              (() => {
                throw new Error(`Unknown ExpressionAttributeName: ${token}`);
              })())
            : token;

        const current = store.get(photoId);

        if (ConditionExpression) {
          const clauses = ConditionExpression.split(/\s+AND\s+/);
          for (const rawClause of clauses) {
            const clause = rawClause.trim();
            let matched = false;

            const existsMatch = /^attribute_exists\(([^)]+)\)$/.exec(clause);
            if (clause === "(attribute_not_exists(#schema) OR #schema <> :v2)") {
              matched = current?.schemaVersion !== ExpressionAttributeValues[":v2"];
            } else if (existsMatch) {
              const attr = resolveName(existsMatch[1].trim());
              matched =
                current !== undefined &&
                Object.prototype.hasOwnProperty.call(current, attr) &&
                current[attr] !== undefined;
            } else {
              const gteMatch = /^(\S+)\s*>=\s*(:\w+)$/.exec(clause);
              if (gteMatch) {
                const attr = resolveName(gteMatch[1]);
                const expected = ExpressionAttributeValues[gteMatch[2]];
                const actual = current?.[attr];
                matched =
                  typeof actual === "number" &&
                  typeof expected === "number" &&
                  actual >= expected;
              } else {
                const eqMatch = /^(\S+)\s*=\s*(:\w+)$/.exec(clause);
                if (eqMatch) {
                  const attr = resolveName(eqMatch[1]);
                  const expected = ExpressionAttributeValues[eqMatch[2]];
                  matched = current !== undefined && current[attr] === expected;
                } else {
                  const inMatch = /^(\S+)\s+IN\s+\(([^)]+)\)$/.exec(clause);
                  if (inMatch) {
                    const attr = resolveName(inMatch[1]);
                    const allowed = inMatch[2]
                      .split(",")
                      .map((p) => ExpressionAttributeValues[p.trim()]);
                    matched =
                      current !== undefined && allowed.includes(current[attr]);
                  } else {
                    throw new Error(`Unsupported ConditionExpression clause: ${clause}`);
                  }
                }
              }
            }

            if (!matched) {
              const oldItem =
                ReturnValuesOnConditionCheckFailure === "ALL_OLD" && current
                  ? options.rawConditionalItem
                    ? toRawAttributeValues(current)
                    : structuredClone(current)
                  : undefined;

              const err = new ConditionalCheckFailedException({
                message: "The conditional request failed",
                $metadata: { httpStatusCode: 400 },
              });
              if (oldItem) {
                (err as unknown as { Item: unknown }).Item = oldItem;
              }
              throw err;
            }
          }
        }

        const updated: StoredItem = current ? structuredClone(current) : { photoId };

        if (UpdateExpression) {
          const setMatch = /\bSET\s+(.+?)(?=\s+\bREMOVE\b|$)/.exec(UpdateExpression);
          if (setMatch) {
            for (const assignment of setMatch[1].split(",")) {
              const eq = /^(\S+)\s*=\s*(:\w+)$/.exec(assignment.trim());
              if (!eq) {
                throw new Error(`Unsupported SET assignment: ${assignment}`);
              }
              updated[resolveName(eq[1])] = ExpressionAttributeValues[eq[2]];
            }
          }

          const removeMatch = /\bREMOVE\s+(.+?)(?=\s+\bSET\b|$)/.exec(UpdateExpression);
          if (removeMatch) {
            for (const target of removeMatch[1].split(",")) {
              delete updated[resolveName(target.trim())];
            }
          }
        }

        store.set(photoId, updated);
        return {};
      }

      throw new Error("Unsupported DynamoDB command");
    },
  };

  return { client, store };
}

type InitialStateKind =
  | "missing"
  | "expired-connected"
  | "expired-processing"
  | "connected"
  | "processing"
  | "done"
  | "error";

function makeInitialItems(kind: InitialStateKind): Record<string, StoredItem> {
  if (kind === "missing") {
    return {};
  }
  if (kind === "expired-connected") {
    return {
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        status: "connected",
        ttl: NOW_SEC - 1,
        updatedAt: NOW_MS - 10_000,
      },
    };
  }
  if (kind === "expired-processing") {
    return {
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        status: "processing",
        ttl: NOW_SEC - 1,
        updatedAt: NOW_MS - 10_000,
      },
    };
  }
  const base: StoredItem = {
    photoId: PHOTO_ID,
    status: kind,
    ttl: NOW_SEC + 3600,
    updatedAt: NOW_MS - 10_000,
  };
  if (kind === "done") {
    base.verdict = "nice";
  }
  if (kind === "error") {
    base.errorCode = "NO_FACE";
    base.error = "No face found";
  }
  return { [PHOTO_ID]: base };
}

const TARGET_TRANSITIONS: readonly {
  name: "processing" | "done" | "error";
  transition: SetStatusTransition;
}[] = [
  { name: "processing", transition: { status: "processing" } },
  { name: "done", transition: { status: "done", verdict: "naughty" } },
  {
    name: "error",
    transition: {
      status: "error",
      errorCode: "INTERNAL",
      errorMessage: "Pipeline failed",
    },
  },
];

describe("set-status", () => {
  it("exposes the canonical allowed prior states per target status", () => {
    expect(ALLOWED_PREVIOUS_STATUSES).toEqual({
      processing: ["connected", "processing"],
      done: ["processing"],
      error: ["connected", "processing"],
    });
  });

  describe("exhaustive state transition matrix", () => {
    const matrix: {
      initial: InitialStateKind;
      target: "processing" | "done" | "error";
      shouldUpdate: boolean;
      expectedCurrentStatus?: PhotoStatus;
    }[] = [
      { initial: "missing", target: "processing", shouldUpdate: false },
      { initial: "missing", target: "done", shouldUpdate: false },
      { initial: "missing", target: "error", shouldUpdate: false },

      {
        initial: "expired-connected",
        target: "processing",
        shouldUpdate: false,
        expectedCurrentStatus: "connected",
      },
      {
        initial: "expired-connected",
        target: "done",
        shouldUpdate: false,
        expectedCurrentStatus: "connected",
      },
      {
        initial: "expired-connected",
        target: "error",
        shouldUpdate: false,
        expectedCurrentStatus: "connected",
      },
      {
        initial: "expired-processing",
        target: "processing",
        shouldUpdate: false,
        expectedCurrentStatus: "processing",
      },
      {
        initial: "expired-processing",
        target: "done",
        shouldUpdate: false,
        expectedCurrentStatus: "processing",
      },
      {
        initial: "expired-processing",
        target: "error",
        shouldUpdate: false,
        expectedCurrentStatus: "processing",
      },

      { initial: "connected", target: "processing", shouldUpdate: true },
      {
        initial: "connected",
        target: "done",
        shouldUpdate: false,
        expectedCurrentStatus: "connected",
      },
      { initial: "connected", target: "error", shouldUpdate: true },

      { initial: "processing", target: "processing", shouldUpdate: true },
      { initial: "processing", target: "done", shouldUpdate: true },
      { initial: "processing", target: "error", shouldUpdate: true },

      {
        initial: "done",
        target: "processing",
        shouldUpdate: false,
        expectedCurrentStatus: "done",
      },
      {
        initial: "done",
        target: "done",
        shouldUpdate: false,
        expectedCurrentStatus: "done",
      },
      {
        initial: "done",
        target: "error",
        shouldUpdate: false,
        expectedCurrentStatus: "done",
      },

      {
        initial: "error",
        target: "processing",
        shouldUpdate: false,
        expectedCurrentStatus: "error",
      },
      {
        initial: "error",
        target: "done",
        shouldUpdate: false,
        expectedCurrentStatus: "error",
      },
      {
        initial: "error",
        target: "error",
        shouldUpdate: false,
        expectedCurrentStatus: "error",
      },
    ];

    for (const row of matrix) {
      it(`${row.initial} -> ${row.target} (${row.shouldUpdate ? "updates" : "conflicts"})`, async () => {
        const initialItems = makeInitialItems(row.initial);
        const beforeSnapshot = structuredClone(initialItems[PHOTO_ID]);
        const { client, store } = createInMemoryDdb(initialItems);
        const { transition } = TARGET_TRANSITIONS.find((t) => t.name === row.target)!;

        const result = await setStatus({
          tableName: TABLE,
          photoId: PHOTO_ID,
          client,
          nowMs: NOW_MS,
          ...transition,
        });

        if (row.shouldUpdate) {
          expect(result).toEqual({ updated: true, status: row.target });
          const stored = store.get(PHOTO_ID);
          expect(stored?.status).toBe(row.target);
          expect(stored?.updatedAt).toBe(NOW_MS);
          if (transition.status === "done") {
            expect(stored?.verdict).toBe("naughty");
          }
          if (transition.status === "error") {
            expect(stored?.errorCode).toBe("INTERNAL");
            expect(stored?.error).toBe("Pipeline failed");
          }
        } else {
          expect(result).toEqual(
            row.expectedCurrentStatus
              ? {
                  updated: false,
                  reason: "conflict",
                  currentStatus: row.expectedCurrentStatus,
                }
              : { updated: false, reason: "conflict" },
          );
          expect(store.get(PHOTO_ID)).toEqual(beforeSnapshot);
        }
      });
    }
  });

  it("treats ttl equal to floor(nowMs / 1000) as unexpired", async () => {
    const { client, store } = createInMemoryDdb({
      [PHOTO_ID]: { photoId: PHOTO_ID, status: "connected", ttl: NOW_SEC },
    });

    const result = await setStatus({
      tableName: TABLE,
      photoId: PHOTO_ID,
      status: "processing",
      nowMs: NOW_MS,
      client,
    });

    expect(result).toEqual({ updated: true, status: "processing" });
    expect(store.get(PHOTO_ID)?.status).toBe("processing");
  });

  it("removes stale error and errorCode attributes when transitioning to done", async () => {
    const { client, store } = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        status: "processing",
        ttl: NOW_SEC + 600,
        errorCode: "INTERNAL",
        error: "Transient glitch",
      },
    });

    const result = await setStatus({
      tableName: TABLE,
      photoId: PHOTO_ID,
      status: "done",
      verdict: "nice",
      nowMs: NOW_MS,
      client,
    });

    expect(result).toEqual({ updated: true, status: "done" });
    const stored = store.get(PHOTO_ID);
    expect(stored?.status).toBe("done");
    expect(stored?.verdict).toBe("nice");
    expect(stored).not.toHaveProperty("error");
    expect(stored).not.toHaveProperty("errorCode");
  });

  it("supports idempotent processing -> processing retries without altering unrelated fields", async () => {
    const { client, store } = createInMemoryDdb({
      [PHOTO_ID]: {
        photoId: PHOTO_ID,
        status: "processing",
        connectionId: "conn-123",
        verdict: "nice",
        ttl: NOW_SEC + 600,
        updatedAt: NOW_MS - 5000,
      },
    });

    const result = await setStatus({
      tableName: TABLE,
      photoId: PHOTO_ID,
      status: "processing",
      nowMs: NOW_MS,
      client,
    });

    expect(result).toEqual({ updated: true, status: "processing" });
    expect(store.get(PHOTO_ID)).toMatchObject({
      status: "processing",
      connectionId: "conn-123",
      verdict: "nice",
      updatedAt: NOW_MS,
    });
  });

  it.each(TARGET_TRANSITIONS)("blocks a legacy $name write on schema-2 records", async ({ transition }) => {
    const initial = { photoId: PHOTO_ID, schemaVersion: 2, status: "processing", ttl: NOW_SEC + 600 };
    const { client, store } = createInMemoryDdb({ [PHOTO_ID]: initial });
    expect(await setStatus({ tableName: TABLE, photoId: PHOTO_ID, nowMs: NOW_MS, client, ...transition }))
      .toEqual({ updated: false, reason: "conflict", currentStatus: "processing" });
    expect(store.get(PHOTO_ID)).toEqual(initial);
  });

  it("extracts currentStatus from raw DynamoDB { S } AttributeValue format on conflict", async () => {
    const { client } = createInMemoryDdb(makeInitialItems("done"), {
      rawConditionalItem: true,
    });

    const result = await setStatus({
      tableName: TABLE,
      photoId: PHOTO_ID,
      status: "error",
      errorCode: "INTERNAL",
      errorMessage: "Late error",
      nowMs: NOW_MS,
      client,
    });

    expect(result).toEqual({
      updated: false,
      reason: "conflict",
      currentStatus: "done",
    });
  });

  it("handles duck-typed ConditionalCheckFailedException errors", async () => {
    const client: DdbSendClient = {
      async send() {
        const err = new Error("Conditional check failed");
        err.name = "ConditionalCheckFailedException";
        (err as unknown as { Item: unknown }).Item = { status: "error" };
        throw err;
      },
    };

    const result = await setStatus({
      tableName: TABLE,
      photoId: PHOTO_ID,
      status: "processing",
      nowMs: NOW_MS,
      client,
    });

    expect(result).toEqual({
      updated: false,
      reason: "conflict",
      currentStatus: "error",
    });
  });

  it("rethrows non-conditional DynamoDB errors", async () => {
    const throttlingError = new Error("Provisioned throughput exceeded");
    throttlingError.name = "ProvisionedThroughputExceededException";

    const client: DdbSendClient = {
      async send() {
        throw throttlingError;
      },
    };

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID,
        status: "processing",
        nowMs: NOW_MS,
        client,
      }),
    ).rejects.toBe(throttlingError);
  });

  it("validates boundary inputs before calling DynamoDB", async () => {
    let called = false;
    const client: DdbSendClient = {
      async send() {
        called = true;
        return {};
      },
    };

    await expect(
      setStatus({
        tableName: "   ",
        photoId: PHOTO_ID,
        status: "processing",
        client,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID.toUpperCase(),
        status: "processing",
        client,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID,
        status: "done",
        verdict: "maybe" as never,
        client,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID,
        status: "error",
        errorCode: "UNKNOWN" as never,
        errorMessage: "boom",
        client,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID,
        status: "error",
        errorCode: "INTERNAL",
        errorMessage: "   ",
        client,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      setStatus({
        tableName: TABLE,
        photoId: PHOTO_ID,
        status: "processing",
        nowMs: Number.NaN,
        client,
      }),
    ).rejects.toThrow(RangeError);

    expect(called).toBe(false);
  });

  describe("getSessionItem and client singleton", () => {
    it("returns the session item when present and null when missing", async () => {
      const session: PhotoSessionItem = {
        photoId: PHOTO_ID,
        connectionId: "conn-1",
        status: "connected",
        ttl: NOW_SEC + 3600,
      };
      const { client } = createInMemoryDdb({ [PHOTO_ID]: { ...session } });

      expect(await getSessionItem(TABLE, PHOTO_ID, client)).toEqual(session);
      expect(
        await getSessionItem(
          TABLE,
          "00000000-0000-4000-8000-000000000000",
          client,
        ),
      ).toBeNull();
    });

    it("issues a strongly consistent GetCommand in getSessionItem", async () => {
      const captured: GetCommand[] = [];
      const client: AwsSendClient = {
        async send(command: unknown) {
          if (command instanceof GetCommand) {
            captured.push(command);
            return {};
          }
          throw new Error("Unexpected DynamoDB command");
        },
      };
      const s3AliasCheck: S3SendClient = client;

      await getSessionItem(`  ${TABLE}  `, PHOTO_ID, s3AliasCheck);

      expect(captured).toHaveLength(1);
      expect(captured[0].input).toEqual({
        TableName: TABLE,
        Key: { photoId: PHOTO_ID },
        ConsistentRead: true,
      });
    });

    it("rejects invalid tableName or photoId in getSessionItem", async () => {
      const { client } = createInMemoryDdb();
      await expect(getSessionItem("", PHOTO_ID, client)).rejects.toThrow(
        RangeError,
      );
      await expect(getSessionItem(TABLE, "bad-id", client)).rejects.toThrow(
        RangeError,
      );
    });

    it("reuses and resets the DynamoDB document client singleton", () => {
      resetDynamoDBClient();
      const first = getDynamoDBDocumentClient();
      const second = getDynamoDBDocumentClient();
      expect(first).toBe(second);

      resetDynamoDBClient();
      const third = getDynamoDBDocumentClient();
      expect(third).not.toBe(first);
      resetDynamoDBClient();
    });
  });

  describe("isConditionalCheckFailedError", () => {
    it("returns true for ConditionalCheckFailedException instances", () => {
      const err = new ConditionalCheckFailedException({
        message: "The conditional request failed",
        $metadata: { httpStatusCode: 400 },
      });
      expect(isConditionalCheckFailedError(err)).toBe(true);
    });

    it("returns true for plain objects with name ConditionalCheckFailedException", () => {
      expect(
        isConditionalCheckFailedError({
          name: "ConditionalCheckFailedException",
        }),
      ).toBe(true);
    });

    it("returns false for other errors", () => {
      expect(isConditionalCheckFailedError(new Error("boom"))).toBe(false);
      expect(
        isConditionalCheckFailedError(
          Object.assign(new Error("throttled"), {
            name: "ProvisionedThroughputExceededException",
          }),
        ),
      ).toBe(false);
      expect(
        isConditionalCheckFailedError({ name: "ValidationException" }),
      ).toBe(false);
      expect(isConditionalCheckFailedError({})).toBe(false);
    });

    it("returns false for null and primitive values", () => {
      expect(isConditionalCheckFailedError(null)).toBe(false);
      expect(isConditionalCheckFailedError(undefined)).toBe(false);
      expect(
        isConditionalCheckFailedError("ConditionalCheckFailedException"),
      ).toBe(false);
      expect(isConditionalCheckFailedError(400)).toBe(false);
      expect(isConditionalCheckFailedError(true)).toBe(false);
      expect(
        isConditionalCheckFailedError(Symbol("ConditionalCheckFailedException")),
      ).toBe(false);
    });
  });
});
