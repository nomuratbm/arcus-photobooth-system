import {
  ConditionalCheckFailedException,
  DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { buildFinalPhotoKey, validatePhotoId } from "./photo-id.js";
import {
  isErrorCode,
  isPhotoStatus,
  isVerdict,
  type DdbSendClient,
  type PhotoSessionItem,
  type PhotoStatus,
  type SetStatusOptions,
  type SetStatusResult,
  type TargetPhotoStatus,
} from "./types.js";

export const ALLOWED_PREVIOUS_STATUSES: Readonly<
  Record<TargetPhotoStatus, readonly PhotoStatus[]>
> = {
  processing: ["connected", "processing"],
  done: ["processing"],
  error: ["connected", "processing"],
};

let ddbDocClientInstance: DynamoDBDocumentClient | null = null;

export function getDynamoDBDocumentClient(): DynamoDBDocumentClient {
  if (!ddbDocClientInstance) {
    const rawClient = new DynamoDBClient({});
    ddbDocClientInstance = DynamoDBDocumentClient.from(rawClient, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return ddbDocClientInstance;
}

export function resetDynamoDBClient(): void {
  ddbDocClientInstance = null;
}

function assertTableName(tableName: unknown): string {
  if (typeof tableName !== "string" || tableName.trim().length === 0) {
    throw new RangeError("tableName must be a non-empty string");
  }
  return tableName.trim();
}

function assertPhotoId(photoId: unknown): string {
  const valid = validatePhotoId(photoId);
  if (!valid) {
    throw new RangeError("photoId must be a valid lowercase UUID v4");
  }
  return valid;
}

function resolveNowMs(nowMs: unknown): number {
  if (nowMs === undefined) {
    return Date.now();
  }
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs) || nowMs < 0) {
    throw new RangeError("nowMs must be a finite non-negative number");
  }
  return nowMs;
}

export function isConditionalCheckFailedError(err: unknown): boolean {
  if (err instanceof ConditionalCheckFailedException) {
    return true;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { name?: unknown }).name === "ConditionalCheckFailedException"
  );
}

function extractCurrentStatus(err: unknown): PhotoStatus | undefined {
  if (typeof err !== "object" || err === null) {
    return undefined;
  }
  const item = (err as { Item?: Record<string, unknown> }).Item;
  if (!item || typeof item !== "object") {
    return undefined;
  }
  const rawStatus = item.status;
  const candidate =
    typeof rawStatus === "string"
      ? rawStatus
      : typeof rawStatus === "object" &&
          rawStatus !== null &&
          typeof (rawStatus as { S?: unknown }).S === "string"
        ? (rawStatus as { S: string }).S
        : undefined;
  return isPhotoStatus(candidate) ? candidate : undefined;
}

function buildCondition(allowedPrevious: readonly PhotoStatus[]): {
  conditionExpression: string;
  previousValues: Record<string, PhotoStatus>;
} {
  const previousValues: Record<string, PhotoStatus> = {};
  const placeholders = allowedPrevious.map((status, index) => {
    const key = `:prev${index}`;
    previousValues[key] = status;
    return key;
  });

  const statusClause =
    placeholders.length === 1
      ? `#status = ${placeholders[0]}`
      : `#status IN (${placeholders.join(", ")})`;

  return {
    conditionExpression: `attribute_exists(photoId) AND #ttl >= :nowSec AND ${statusClause}`,
    previousValues,
  };
}

export async function getSessionItem(
  tableName: string,
  photoId: string,
  client?: DdbSendClient,
): Promise<PhotoSessionItem | null> {
  const validTableName = assertTableName(tableName);
  const validPhotoId = assertPhotoId(photoId);
  const ddb = client ?? getDynamoDBDocumentClient();

  const response = await ddb.send(
    new GetCommand({
      TableName: validTableName,
      Key: { photoId: validPhotoId },
      ConsistentRead: true,
    }),
  );

  return (response?.Item as PhotoSessionItem | undefined) ?? null;
}

export async function setStatus(
  options: SetStatusOptions,
): Promise<SetStatusResult> {
  if (!options || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }

  const tableName = assertTableName(options.tableName);
  const photoId = assertPhotoId(options.photoId);
  const nowMs = resolveNowMs(options.nowMs);
  const nowSec = Math.floor(nowMs / 1000);

  let updateExpression: string;
  let expressionAttributeNames: Record<string, string>;
  let expressionAttributeValues: Record<string, unknown>;
  let targetStatus: TargetPhotoStatus;

  switch (options.status) {
    case "processing": {
      targetStatus = "processing";
      updateExpression = "SET #status = :status, #updatedAt = :updatedAt";
      expressionAttributeNames = {
        "#status": "status",
        "#ttl": "ttl",
        "#updatedAt": "updatedAt",
      };
      expressionAttributeValues = {
        ":status": "processing",
        ":updatedAt": nowMs,
        ":nowSec": nowSec,
      };
      break;
    }
    case "done": {
      if (!isVerdict(options.verdict)) {
        throw new RangeError('verdict must be "nice" or "naughty"');
      }
      targetStatus = "done";
      updateExpression =
        "SET #status = :status, #verdict = :verdict, #updatedAt = :updatedAt REMOVE #error, #errorCode";
      expressionAttributeNames = {
        "#status": "status",
        "#ttl": "ttl",
        "#verdict": "verdict",
        "#updatedAt": "updatedAt",
        "#error": "error",
        "#errorCode": "errorCode",
      };
      expressionAttributeValues = {
        ":status": "done",
        ":verdict": options.verdict,
        ":updatedAt": nowMs,
        ":nowSec": nowSec,
      };
      break;
    }
    case "error": {
      if (!isErrorCode(options.errorCode)) {
        throw new RangeError("errorCode must be a valid canonical ErrorCode");
      }
      if (
        typeof options.errorMessage !== "string" ||
        options.errorMessage.trim().length === 0
      ) {
        throw new RangeError("errorMessage must be a non-empty string");
      }
      targetStatus = "error";
      updateExpression =
        "SET #status = :status, #errorCode = :errorCode, #error = :error, #updatedAt = :updatedAt";
      expressionAttributeNames = {
        "#status": "status",
        "#ttl": "ttl",
        "#errorCode": "errorCode",
        "#error": "error",
        "#updatedAt": "updatedAt",
      };
      expressionAttributeValues = {
        ":status": "error",
        ":errorCode": options.errorCode,
        ":error": options.errorMessage,
        ":updatedAt": nowMs,
        ":nowSec": nowSec,
      };
      break;
    }
    default:
      throw new RangeError("status must be processing, done, or error");
  }

  let { conditionExpression, previousValues } = buildCondition(
    ALLOWED_PREVIOUS_STATUSES[targetStatus],
  );
  expressionAttributeNames["#schema"] = "schemaVersion";
  expressionAttributeValues[":v2"] = 2;
  if (options.leaseToken !== undefined) {
    if (typeof options.leaseToken !== "string" || !options.leaseToken.trim() || targetStatus === "processing") {
      throw new RangeError("A lease token is only valid for fenced terminal writes");
    }
    conditionExpression = "attribute_exists(photoId) AND #schema = :v2 AND #ttl > :nowSec AND #status = :processing AND #leaseToken = :leaseToken AND #leaseExpiresAt > :nowSec";
    previousValues = {};
    Object.assign(expressionAttributeNames, {
      "#leaseToken": "leaseToken", "#leaseExpiresAt": "leaseExpiresAt",
    });
    Object.assign(expressionAttributeValues, {
      ":processing": "processing", ":leaseToken": options.leaseToken,
    });
    if (targetStatus === "done") {
      if (options.finalKey !== buildFinalPhotoKey(photoId)) {
        throw new RangeError("Fenced done requires the canonical finalKey");
      }
      expressionAttributeNames["#finalKey"] = "finalKey";
      expressionAttributeValues[":finalKey"] = options.finalKey;
      updateExpression = updateExpression.replace(" REMOVE", ", #finalKey = :finalKey REMOVE");
      conditionExpression += " AND #verdict = :verdict";
    }
  } else {
    // Legacy callers cannot claim or complete a schema-2 session without fencing.
    conditionExpression += " AND (attribute_not_exists(#schema) OR #schema <> :v2)";
  }

  const ddb = options.client ?? getDynamoDBDocumentClient();

  try {
    await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { photoId },
        ConditionExpression: conditionExpression,
        UpdateExpression: updateExpression,
        ExpressionAttributeNames: expressionAttributeNames,
        ExpressionAttributeValues: {
          ...expressionAttributeValues,
          ...previousValues,
        },
        ReturnValuesOnConditionCheckFailure: "ALL_OLD",
      }),
    );

    return { updated: true, status: targetStatus };
  } catch (err: unknown) {
    if (isConditionalCheckFailedError(err)) {
      const currentStatus = extractCurrentStatus(err);
      return currentStatus
        ? { updated: false, reason: "conflict", currentStatus }
        : { updated: false, reason: "conflict" };
    }
    throw err;
  }
}
