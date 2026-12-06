import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  epochSeconds, getSessionItem, isLiveSession, notifyKiosk, terminalSessionMessage,
  validateEventId, validatePhotoId,
} from "../../shared/lib/dist/lib/index.js";

let docClient;

function getDocClient(inject) {
  if (inject) return inject;
  if (!docClient) {
    docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  }
  return docClient;
}

function extractQuery(event, name) {
  if (!event) return null;

  const qs = event.queryStringParameters;
  const mvqs = event.multiValueQueryStringParameters;

  let candidate = null;

  if (mvqs && mvqs[name] !== undefined) {
    if (!Array.isArray(mvqs[name]) || mvqs[name].length !== 1) {
      return null;
    }
    const val = mvqs[name][0];
    if (typeof val !== "string") {
      return null;
    }
    candidate = val;
  }

  if (qs && qs[name] !== undefined) {
    if (typeof qs[name] !== "string") {
      return null;
    }
    if (candidate !== null && candidate !== qs[name]) {
      return null;
    }
    if (candidate === null) {
      candidate = qs[name];
    }
  }

  return candidate;
}

async function resume(event, connectionId, tableName, client, wsClient, currentTime) {
  if (event.isBase64Encoded || typeof event.body !== "string" || Buffer.byteLength(event.body) > 1024) {
    return { statusCode: 400 };
  }
  let request;
  try { request = JSON.parse(event.body); } catch { return { statusCode: 400 }; }
  if (!request || request.action !== "resume" || !validatePhotoId(request.photoId)
    || Object.keys(request).some((key) => key !== "action" && key !== "photoId")) {
    return { statusCode: 400 };
  }
  const session = await getSessionItem(tableName, request.photoId, client);
  if (!isLiveSession(session, currentTime) || session.connectionId !== connectionId) return { statusCode: 409 };
  const message = terminalSessionMessage(session);
  if (!message) return { statusCode: 200 };
  if (!process.env.WS_ENDPOINT) return { statusCode: 500 };
  const result = await notifyKiosk({
    tableName, photoId: request.photoId, wsEndpoint: process.env.WS_ENDPOINT, message,
    ddbClient: client, wsClient, expectedConnectionId: connectionId, nowMs: currentTime,
  });
  return { statusCode: !result.delivered && result.reason === "no_connection" ? 409 : 200 };
}

export async function handler(event, context, { ddbClient, now, wsClient } = {}) {
  const tableName = process.env.TABLE_NAME;
  if (!tableName) {
    return { statusCode: 500 };
  }

  const connectionId =
    event &&
    event.requestContext &&
    event.requestContext.connectionId;

  if (!connectionId || typeof connectionId !== "string") {
    return { statusCode: 400 };
  }

  const currentTime = now ? now() : Date.now();
  const nowEpoch = epochSeconds(currentTime);
  const client = getDocClient(ddbClient);
  const route = event.requestContext?.routeKey;
  if (route === "$default") return resume(event, connectionId, tableName, client, wsClient, currentTime);
  if (route && route !== "$connect") return { statusCode: 400 };

  const rawPhotoId = extractQuery(event, "photoId");
  if (!rawPhotoId) {
    return { statusCode: 400 };
  }

  const photoId = validatePhotoId(rawPhotoId);
  if (!photoId) {
    return { statusCode: 400 };
  }

  const suppliedEvent = event.queryStringParameters?.eventId !== undefined
    || event.multiValueQueryStringParameters?.eventId !== undefined;
  const eventId = validateEventId(suppliedEvent ? extractQuery(event, "eventId") : process.env.DEFAULT_EVENT_ID);
  if (!eventId) return { statusCode: suppliedEvent ? 400 : 500 };
  const ttlValue = nowEpoch + 3600;

  try {
    await client.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { photoId },
        UpdateExpression:
          "SET connectionId = :cid, #ttl = :ttl, #st = :initial_status, #schema = :v2, #event = :event, #shots = :shots, #updatedAt = :updatedAt",
        ConditionExpression: "attribute_not_exists(photoId)",
        ExpressionAttributeNames: {
          "#ttl": "ttl",
          "#st": "status", "#schema": "schemaVersion", "#event": "eventId",
          "#shots": "shots", "#updatedAt": "updatedAt",
        },
        ExpressionAttributeValues: {
          ":cid": connectionId,
          ":ttl": ttlValue,
          ":initial_status": "connected", ":v2": 2, ":event": eventId,
          ":shots": {}, ":updatedAt": currentTime,
        },
      })
    );
  } catch (err) {
    if (err.name !== "ConditionalCheckFailedException") throw err;
    // Separate create/reconnect writes prevent converting or resetting existing records.
    try {
      await client.send(new UpdateCommand({
        TableName: tableName, Key: { photoId },
        UpdateExpression: "SET connectionId = :cid, #ttl = :ttl, #updatedAt = :updatedAt",
        ConditionExpression: "attribute_exists(photoId) AND #ttl > :now_epoch"
          + (suppliedEvent ? " AND (attribute_not_exists(#event) OR #event = :event)" : ""),
        ExpressionAttributeNames: {
          "#ttl": "ttl", "#updatedAt": "updatedAt", ...(suppliedEvent ? { "#event": "eventId" } : {}),
        },
        ExpressionAttributeValues: {
          ":cid": connectionId, ":ttl": ttlValue, ":now_epoch": nowEpoch, ":updatedAt": currentTime,
          ...(suppliedEvent ? { ":event": eventId } : {}),
        },
      }));
    } catch (reconnectError) {
      if (reconnectError.name === "ConditionalCheckFailedException") return { statusCode: 409 };
      throw reconnectError;
    }
  }

  return { statusCode: 200 };
}
