import { describe, it, before, after, beforeEach, mock } from "node:test";
import { createRequire } from "node:module";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import assert from "node:assert/strict";
import { handler } from "../index.mjs";

const VALID_UUID = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";

function makeEvent(photoId, connectionId, multiValue) {
  return {
    requestContext: { connectionId },
    queryStringParameters: photoId !== undefined ? { photoId } : null,
    multiValueQueryStringParameters: multiValue !== undefined ? multiValue : null,
  };
}

function makeDdbClient() {
  const calls = [];
  return {
    calls,
    send: mock.fn(async (cmd) => {
      calls.push(cmd);
      return {};
    }),
  };
}

function makeDdbClientThatThrows(errorName) {
  return {
    calls: [],
    send: mock.fn(async () => {
      const err = new Error("mocked");
      err.name = errorName;
      throw err;
    }),
  };
}

describe("ws-connect", () => {
  beforeEach(() => {
    process.env.TABLE_NAME = "test-table";
    process.env.DEFAULT_EVENT_ID = "default";
    process.env.WS_ENDPOINT = "https://example.execute-api.ap-southeast-1.amazonaws.com/dev";
  });

  it("saves a new photo with status connected and one-hour TTL", async () => {
    const ddb = makeDdbClient();
    const fixedTime = 1700000000000;
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1"),
      {},
      { ddbClient: ddb, now: () => fixedTime }
    );

    assert.equal(result.statusCode, 200);
    assert.equal(ddb.calls.length, 1);

    const input = ddb.calls[0].input;
    assert.equal(input.TableName, "test-table");
    assert.deepStrictEqual(input.Key, { photoId: VALID_UUID });
    assert.equal(input.ExpressionAttributeValues[":cid"], "conn-1");
    assert.equal(input.ExpressionAttributeValues[":ttl"], Math.floor(fixedTime / 1000) + 3600);
    assert.equal(input.ExpressionAttributeValues[":initial_status"], "connected");
    assert.equal(input.ConditionExpression, "attribute_not_exists(photoId)");
    assert.equal(input.ExpressionAttributeValues[":v2"], 2);
    assert.equal(input.ExpressionAttributeValues[":event"], "default");
    assert.deepEqual(input.ExpressionAttributeValues[":shots"], {});
    assert.ok(!Object.values(input.ExpressionAttributeValues).some((value) => value instanceof Set));
  });

  it("rejects missing photoId", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent(undefined, "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects empty photoId", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent("", "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects non-UUID photoId", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent("not-a-uuid", "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects non-v4 UUID (version 1 or 7)", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent("a1b2c3d4-e5f6-7890-abcd-ef1234567890", "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects all-zero photoId", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent("00000000-0000-0000-0000-000000000000", "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects photoId with path traversal", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent("../../../etc/passwd", "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects missing connectionId", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      { requestContext: {}, queryStringParameters: { photoId: VALID_UUID } },
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("returns 500 when TABLE_NAME is not set", async () => {
    delete process.env.TABLE_NAME;
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 500);
    assert.equal(ddb.calls.length, 0);
  });

  it("returns 409 when ConditionalCheckFailedException (expired record)", async () => {
    const ddb = makeDdbClientThatThrows("ConditionalCheckFailedException");
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 409);
  });

  it("propagates real DynamoDB errors", async () => {
    const ddb = makeDdbClientThatThrows("InternalServerError");
    await assert.rejects(
      () =>
        handler(
          makeEvent(VALID_UUID, "conn-1"),
          {},
          { ddbClient: ddb }
        ),
      (err) => err.name === "InternalServerError"
    );
  });

  it("preserves existing status and schema on reconnect using a separate conditional update", async () => {
    const calls = [];
    const ddb = { async send(command) {
      calls.push(command);
      if (calls.length === 1) throw Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" });
      return {};
    } };
    const result = await handler(makeEvent(VALID_UUID, "conn-2"), {}, { ddbClient: ddb, now: () => 1700000000000 });
    assert.equal(result.statusCode, 200);
    assert.equal(calls.length, 2);
    const input = calls[1].input;
    assert.equal(input.UpdateExpression, "SET connectionId = :cid, #ttl = :ttl, #updatedAt = :updatedAt");
    assert.equal(input.ConditionExpression, "attribute_exists(photoId) AND #ttl > :now_epoch");
    assert.ok(!Object.values(input.ExpressionAttributeNames).includes("shots"));
    assert.ok(!Object.values(input.ExpressionAttributeNames).includes("status"));
    assert.ok(!Object.values(input.ExpressionAttributeNames).includes("schemaVersion"));
  });

  it("computes TTL as epoch seconds, not milliseconds", async () => {
    const ddb = makeDdbClient();
    const fixedTime = 1700000000000;
    await handler(
      makeEvent(VALID_UUID, "conn-1"),
      {},
      { ddbClient: ddb, now: () => fixedTime }
    );

    const ttlVal = ddb.calls[0].input.ExpressionAttributeValues[":ttl"];
    assert.equal(ttlVal, 1700000000 + 3600);
    assert.ok(ttlVal < 2000000000);
  });

  it("rejects photoId with uppercase characters", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent(VALID_UUID.toUpperCase(), "conn-1"),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("accepts consistent matching scalar and multiValue parameters", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: [VALID_UUID] }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 200);
    assert.equal(ddb.calls.length, 1);
  });

  it("rejects scalar photoId with duplicate multiValueQueryStringParameters", async () => {
    const ddb = makeDdbClient();
    const otherId = "b1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: [VALID_UUID, otherId] }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects scalar photoId with identical duplicate multiValueQueryStringParameters", async () => {
    const ddb = makeDdbClient();
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: [VALID_UUID, VALID_UUID] }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("rejects inconsistent scalar and multiValue photoId values", async () => {
    const ddb = makeDdbClient();
    const otherId = "b1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
    const result = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: [otherId] }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(result.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });

  it("initializes the supplied event and never posts during the connect handshake", async () => {
    const event = makeEvent(VALID_UUID, "conn");
    event.queryStringParameters.eventId = "Xmas-2026";
    const ddb = makeDdbClient();
    const wsClient = { send() { throw new Error("Must not send during connect"); } };
    assert.equal((await handler(event, {}, { ddbClient: ddb, wsClient })).statusCode, 200);
    assert.equal(ddb.calls[0].input.ExpressionAttributeValues[":event"], "Xmas-2026");
  });

  it("rejects invalid/duplicate event segments and missing default configuration", async () => {
    for (const value of ["", "../x", "x/y", "a".repeat(65)]) {
      const event = makeEvent(VALID_UUID, "conn"); event.queryStringParameters.eventId = value;
      const ddb = makeDdbClient();
      assert.equal((await handler(event, {}, { ddbClient: ddb })).statusCode, 400);
      assert.equal(ddb.calls.length, 0);
    }
    const event = makeEvent(VALID_UUID, "conn", { eventId: ["x", "x"] });
    assert.equal((await handler(event, {}, { ddbClient: makeDdbClient() })).statusCode, 400);
    delete process.env.DEFAULT_EVENT_ID;
    assert.equal((await handler(makeEvent(VALID_UUID, "conn"), {}, { ddbClient: makeDdbClient() })).statusCode, 500);
  });

  it("guards an explicitly supplied event on reconnect", async () => {
    const calls = [];
    const ddbClient = { async send(command) {
      calls.push(command);
      throw Object.assign(new Error("conflict"), { name: "ConditionalCheckFailedException" });
    } };
    const event = makeEvent(VALID_UUID, "conn"); event.queryStringParameters.eventId = "other";
    assert.equal((await handler(event, {}, { ddbClient })).statusCode, 409);
    assert.match(calls[1].input.ConditionExpression, /#event = :event/);
    assert.equal(calls[1].input.ExpressionAttributeValues[":event"], "other");
  });

  it("rejects malformed multiValueQueryStringParameters (not array or empty)", async () => {
    const ddb = makeDdbClient();
    const res1 = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: "not-an-array" }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(res1.statusCode, 400);
    assert.equal(ddb.calls.length, 0);

    const res2 = await handler(
      makeEvent(VALID_UUID, "conn-1", { photoId: [] }),
      {},
      { ddbClient: ddb }
    );
    assert.equal(res2.statusCode, 400);
    assert.equal(ddb.calls.length, 0);
  });
});

describe("schema-2 reconnect and resume against local DynamoDB", () => {
  let server, rawClient, ddb;
  const fixedTime = 1700000000000;
  const now = () => fixedTime;
  const base = () => ({
    photoId: VALID_UUID, schemaVersion: 2, eventId: "original", status: "done",
    connectionId: "current", ttl: fixedTime / 1000 + 600,
    shots: { "1": { analysisHash: "saved" } }, receivedShots: new Set(["1", "2", "3"]),
    smileRatio: 0.8, verdict: "nice", finalKey: `final/${VALID_UUID}.jpg`, leaseToken: "finished",
  });
  const save = (Item) => ddb.send(new PutCommand({ TableName: "test-table", Item }));
  const read = async () => (await ddb.send(new GetCommand({
    TableName: "test-table", Key: { photoId: VALID_UUID }, ConsistentRead: true,
  }))).Item;
  const resumeEvent = (connectionId = "current", body = JSON.stringify({ action: "resume", photoId: VALID_UUID })) => ({
    requestContext: { routeKey: "$default", connectionId }, body,
  });
  const noSend = { send() { throw new Error("Unexpected notification"); } };

  before(async () => {
    const dynalite = createRequire(new URL("../../../shared/lib/package.json", import.meta.url))("dynalite");
    server = dynalite({ createTableMs: 0 });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    rawClient = new DynamoDBClient({
      endpoint: `http://127.0.0.1:${server.address().port}`, region: "us-east-1",
      credentials: { accessKeyId: "test", secretAccessKey: "test" }, maxAttempts: 1,
    });
    ddb = DynamoDBDocumentClient.from(rawClient);
    await rawClient.send(new CreateTableCommand({
      TableName: "test-table", KeySchema: [{ AttributeName: "photoId", KeyType: "HASH" }],
      AttributeDefinitions: [{ AttributeName: "photoId", AttributeType: "S" }], BillingMode: "PAY_PER_REQUEST",
    }));
  });
  after(async () => {
    rawClient?.destroy();
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  beforeEach(async () => {
    process.env.TABLE_NAME = "test-table";
    process.env.DEFAULT_EVENT_ID = "default";
    process.env.WS_ENDPOINT = "https://example.invalid/dev";
    await save(base());
  });

  it("preserves immutable and terminal data, renews TTL, and replays only after resume", async () => {
    const before = await read();
    assert.equal((await handler(makeEvent(VALID_UUID, "new"), {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 200);
    assert.deepEqual(await read(), { ...before, connectionId: "new", ttl: fixedTime / 1000 + 3600, updatedAt: fixedTime });
    const messages = [];
    const wsClient = { async send(command) { messages.push(command.input); } };
    assert.equal((await handler(resumeEvent("new"), {}, { ddbClient: ddb, now, wsClient })).statusCode, 200);
    assert.equal(messages[0].ConnectionId, "new");
    assert.deepEqual(JSON.parse(Buffer.from(messages[0].Data).toString()), {
      schemaVersion: 2, status: "done", key: `final/${VALID_UUID}.jpg`, verdict: "nice",
    });
  });

  it("preserves legacy records without turning them into schema-2 sessions", async () => {
    const legacy = { photoId: VALID_UUID, status: "processing", ttl: fixedTime / 1000 + 300, analysis: { old: true } };
    await save(legacy);
    assert.equal((await handler(makeEvent(VALID_UUID, "new"), {}, { ddbClient: ddb, now })).statusCode, 200);
    assert.deepEqual(await read(), { ...legacy, connectionId: "new", ttl: fixedTime / 1000 + 3600, updatedAt: fixedTime });
    assert.equal((await handler(resumeEvent("new"), {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 409);
  });

  it("refuses an expired reconnect and an attempt to change the event", async () => {
    const event = makeEvent(VALID_UUID, "new"); event.queryStringParameters.eventId = "different";
    assert.equal((await handler(event, {}, { ddbClient: ddb, now })).statusCode, 409);
    assert.deepEqual(await read(), base());
    const expired = { ...base(), ttl: fixedTime / 1000 }; await save(expired);
    assert.equal((await handler(makeEvent(VALID_UUID, "new"), {}, { ddbClient: ddb, now })).statusCode, 409);
    assert.deepEqual(await read(), expired);
  });

  it("rejects stale, expired, and missing resume sessions without notifying", async () => {
    assert.equal((await handler(resumeEvent("old"), {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 409);
    await save({ ...base(), ttl: fixedTime / 1000 });
    assert.equal((await handler(resumeEvent(), {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 409);
    const missing = resumeEvent("current", JSON.stringify({ action: "resume", photoId: "00000000-0000-4000-8000-000000000000" }));
    assert.equal((await handler(missing, {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 409);
  });

  it("validates resume action, body limits and UUID before reading state", async () => {
    const noRead = { send() { throw new Error("Unexpected read"); } };
    for (const body of ["{", "null", "[]", "x".repeat(1025),
      JSON.stringify({ action: "other", photoId: VALID_UUID }),
      JSON.stringify({ action: "resume", photoId: VALID_UUID.toUpperCase() }),
      JSON.stringify({ action: "resume", photoId: VALID_UUID, extra: true })]) {
      assert.equal((await handler(resumeEvent("current", body), {}, { ddbClient: noRead, now })).statusCode, 400);
    }
    assert.equal((await handler({ ...resumeEvent(), isBase64Encoded: true }, {}, { ddbClient: noRead, now })).statusCode, 400);
  });

  it("acknowledges a collecting session without fabricating a terminal result", async () => {
    await save({ ...base(), status: "connected" });
    assert.equal((await handler(resumeEvent(), {}, { ddbClient: ddb, now, wsClient: noSend })).statusCode, 200);
  });

  it("replays a durable typed error and ignores 410 without changing the record", async () => {
    const failed = { ...base(), status: "error", errorCode: "NO_FACE", error: "No face" }; await save(failed);
    const wsClient = { async send(command) {
      assert.deepEqual(JSON.parse(Buffer.from(command.input.Data).toString()), {
        schemaVersion: 2, status: "error", code: "NO_FACE", message: "No face",
      });
      throw Object.assign(new Error("gone"), { $metadata: { httpStatusCode: 410 } });
    } };
    assert.equal((await handler(resumeEvent(), {}, { ddbClient: ddb, now, wsClient })).statusCode, 200);
    assert.deepEqual(await read(), failed);
  });

  it("surfaces delivery and configuration failures without demoting done", async () => {
    const wsClient = { async send() { throw new Error("management unavailable"); } };
    await assert.rejects(() => handler(resumeEvent(), {}, { ddbClient: ddb, now, wsClient }), /management unavailable/);
    delete process.env.WS_ENDPOINT;
    assert.equal((await handler(resumeEvent(), {}, { ddbClient: ddb, now, wsClient })).statusCode, 500);
    assert.deepEqual(await read(), base());
  });

  it("checks the current connection again immediately before delivery", async () => {
    let reads = 0;
    const ddbClient = { async send(command) {
      assert.equal(command.input.ConsistentRead, true);
      if (++reads === 2) await save({ ...base(), connectionId: "newer" });
      return ddb.send(command);
    } };
    assert.equal((await handler(resumeEvent(), {}, { ddbClient, now, wsClient: noSend })).statusCode, 409);
    assert.equal(reads, 2);
  });
});
