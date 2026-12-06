import { createHash } from "node:crypto";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { buildRawShotKey, validateEventId, validatePhotoId } from "./photo-id.js";
import { verdictFor } from "../scoring/index.js";
import { isVerdict } from "./types.js";
import {
  getDynamoDBDocumentClient, getSessionItem, isConditionalCheckFailedError, setStatus,
} from "./set-status.js";
import type {
  DdbSendClient, FaceAnalysis, KioskMessage, PhotoSessionItem, Point, ShotIndex, ShotKey,
  ThreeShotSessionItem, Verdict,
} from "./types.js";

export const FINALIZATION_LEASE_SECONDS = 45;

/** Input must have passed the analysis validator; JSON normalizes negative zero. */
export function canonicalAnalysisHash(analysis: FaceAnalysis): string {
  const point = ({ x, y }: Point) => ({ x, y });
  const canonical = {
    width: analysis.width, height: analysis.height, smileRatio: analysis.smileRatio,
    faces: analysis.faces.map((face) => ({
      box: { x: face.box.x, y: face.box.y, width: face.box.width, height: face.box.height },
      confidence: face.confidence, leftEye: point(face.leftEye), rightEye: point(face.rightEye),
      nose: point(face.nose), mouthLeft: point(face.mouthLeft), mouthRight: point(face.mouthRight),
    })),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export class AnalysisAcceptanceError extends Error {
  constructor(public readonly code: "ANALYSIS_CONFLICT" | "SESSION_UNAVAILABLE" | "INVALID_ANALYSIS") {
    super(code === "ANALYSIS_CONFLICT" ? "Capture analysis is already accepted and cannot change"
      : code === "INVALID_ANALYSIS" ? "Unable to derive the session verdict"
      : "Photo session is unavailable or cannot accept this capture");
    this.name = "AnalysisAcceptanceError";
  }
}

export interface AcceptShotAnalysisOptions {
  tableName: string;
  photoId: string;
  index: ShotIndex;
  eventId: string;
  analysis: FaceAnalysis;
  nowMs: number;
  client?: DdbSendClient;
  verdictFn?: (ratio: number) => Verdict | null;
}

export async function acceptShotAnalysis(options: AcceptShotAnalysisOptions): Promise<{ ttl: number; verdict?: Verdict }> {
  const { tableName, photoId, index, eventId, analysis, nowMs } = options;
  buildRawShotKey(photoId, index);
  if (!validateEventId(eventId)) throw new RangeError("Invalid eventId");
  const ddb = options.client ?? getDynamoDBDocumentClient();
  const minTtl = epochSeconds(nowMs) + 60;
  const hash = canonicalAnalysisHash(analysis);
  const shotKey = String(index) as ShotKey;
  function available(item: PhotoSessionItem | null): asserts item is ThreeShotSessionItem {
    if (item?.schemaVersion !== 2 || item.status !== "connected" || !Number.isFinite(item.ttl)
      || item.ttl < minTtl || item.eventId !== eventId || !item.shots
      || [1, 2].some((previous) => previous < index && !item.shots?.[String(previous) as ShotKey]?.analysisHash)) {
      throw new AnalysisAcceptanceError("SESSION_UNAVAILABLE");
    }
  }
  function accepted(item: ThreeShotSessionItem): { ttl: number; verdict?: Verdict } {
    if (item.shots[shotKey]?.analysisHash !== hash) throw new AnalysisAcceptanceError("ANALYSIS_CONFLICT");
    if (index === 3 && !isVerdict(item.verdict)) throw new Error("Missing stored aggregate verdict");
    return { ttl: item.ttl, ...(index === 3 ? { verdict: item.verdict! } : {}) };
  }
  const current = await getSessionItem(tableName, photoId, ddb);
  available(current);
  if (current.shots[shotKey]) return accepted(current);

  const names: Record<string, string> = {
    "#schema": "schemaVersion", "#status": "status", "#ttl": "ttl", "#event": "eventId",
    "#shots": "shots", "#index": shotKey, "#updatedAt": "updatedAt",
  };
  const values: Record<string, unknown> = {
    ":v2": 2, ":connected": "connected", ":minTtl": minTtl, ":event": eventId,
    ":shot": { analysis, analysisHash: hash }, ":updatedAt": nowMs,
  };
  let condition = "attribute_exists(photoId) AND #schema = :v2 AND #status = :connected AND #ttl >= :minTtl AND #event = :event AND attribute_not_exists(#shots.#index)";
  let update = "SET #shots.#index = :shot, #updatedAt = :updatedAt";
  for (const previous of [1, 2] as const) {
    if (previous >= index) break;
    names[`#previous${previous}`] = String(previous);
    names["#hash"] = "analysisHash";
    values[`:hash${previous}`] = current.shots[String(previous) as ShotKey]!.analysisHash;
    condition += ` AND #shots.#previous${previous}.#hash = :hash${previous}`;
  }
  if (index === 3) {
    const mean = (current.shots["1"]!.analysis.smileRatio + current.shots["2"]!.analysis.smileRatio + analysis.smileRatio) / 3;
    const verdict = (options.verdictFn ?? verdictFor)(mean);
    if (!Number.isFinite(mean) || !isVerdict(verdict)) throw new AnalysisAcceptanceError("INVALID_ANALYSIS");
    Object.assign(names, { "#mean": "smileRatio", "#verdict": "verdict" });
    Object.assign(values, { ":mean": mean, ":verdict": verdict });
    update += ", #mean = :mean, #verdict = :verdict";
  }
  try {
    const response = await ddb.send(new UpdateCommand({
      TableName: tableName, Key: { photoId }, ConditionExpression: condition, UpdateExpression: update,
      ExpressionAttributeNames: names, ExpressionAttributeValues: values, ReturnValues: "ALL_NEW",
    }));
    const stored = response.Attributes as ThreeShotSessionItem | undefined;
    if (!stored) throw new Error("Missing accepted analysis attributes");
    return accepted(stored);
  } catch (error) {
    if (!isConditionalCheckFailedError(error)) throw error;
    const latest = await getSessionItem(tableName, photoId, ddb);
    available(latest);
    if (!latest.shots[shotKey]) throw new AnalysisAcceptanceError("SESSION_UNAVAILABLE");
    return accepted(latest);
  }
}

export class LeaseLostError extends Error {
  constructor() {
    super("Finalization lease is unavailable or expired");
    this.name = "LeaseLostError";
  }
}

export interface SessionStore {
  get(photoId: string): Promise<PhotoSessionItem | null>;
  recordReceipt(photoId: string, index: ShotIndex, nowMs: number): Promise<void>;
  claim(photoId: string, leaseToken: string, nowMs: number): Promise<ThreeShotSessionItem | null>;
  assertLease(photoId: string, leaseToken: string, nowMs: number): Promise<void>;
  finish(photoId: string, leaseToken: string, result: KioskMessage, nowMs: number): Promise<boolean>;
}

export function isLiveSession(
  session: PhotoSessionItem | null, nowMs: number,
): session is ThreeShotSessionItem {
  return !!session && session.schemaVersion === 2 && Number.isFinite(session.ttl)
    && session.ttl > epochSeconds(nowMs);
}

export function epochSeconds(nowMs: number): number {
  if (!Number.isFinite(nowMs) || nowMs < 0) throw new RangeError("Invalid clock value");
  return Math.floor(nowMs / 1000);
}

function checkIdentity(photoId: string, leaseToken?: string): void {
  if (!validatePhotoId(photoId)) throw new RangeError("Invalid session photoId");
  if (leaseToken !== undefined && (typeof leaseToken !== "string" || !leaseToken.trim())) {
    throw new RangeError("Invalid lease token");
  }
}

export function createSessionStore(tableName: string, client?: DdbSendClient): SessionStore {
  if (!tableName.trim()) throw new RangeError("Missing session table");
  const ddb = client ?? getDynamoDBDocumentClient();
  const get = (photoId: string) => getSessionItem(tableName, photoId, ddb);
  return {
    get,
    async recordReceipt(photoId, index, nowMs) {
      buildRawShotKey(photoId, index);
      try {
        await ddb.send(new UpdateCommand({
          TableName: tableName, Key: { photoId },
          ConditionExpression: "attribute_exists(photoId) AND #schema = :v2 AND #ttl > :now AND #status IN (:connected, :processing)",
          UpdateExpression: "SET #updatedAt = :updatedAt ADD #received :receipt",
          ExpressionAttributeNames: {
            "#schema": "schemaVersion", "#ttl": "ttl", "#status": "status",
            "#updatedAt": "updatedAt", "#received": "receivedShots",
          },
          ExpressionAttributeValues: {
            ":v2": 2, ":now": epochSeconds(nowMs), ":connected": "connected",
            ":processing": "processing", ":updatedAt": nowMs, ":receipt": new Set([String(index)]),
          },
        }));
      } catch (error) {
        // The caller always rereads: terminal duplicates replay; missing/expired records stop.
        if (!isConditionalCheckFailedError(error)) throw error;
      }
    },
    async claim(photoId, leaseToken, nowMs) {
      checkIdentity(photoId, leaseToken);
      const now = epochSeconds(nowMs);
      try {
        const response = await ddb.send(new UpdateCommand({
          TableName: tableName, Key: { photoId },
          ConditionExpression: "attribute_exists(photoId) AND #schema = :v2 AND #ttl > :now AND contains(#received, :one) AND contains(#received, :two) AND contains(#received, :three) AND (#status = :connected OR (#status = :processing AND #leaseExpiresAt <= :now))",
          UpdateExpression: "SET #status = :processing, #leaseToken = :token, #leaseExpiresAt = :expires, #updatedAt = :updatedAt",
          ExpressionAttributeNames: {
            "#schema": "schemaVersion", "#ttl": "ttl", "#status": "status",
            "#received": "receivedShots", "#leaseToken": "leaseToken",
            "#leaseExpiresAt": "leaseExpiresAt", "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":v2": 2, ":now": now, ":one": "1", ":two": "2", ":three": "3",
            ":connected": "connected", ":processing": "processing", ":token": leaseToken,
            ":expires": now + FINALIZATION_LEASE_SECONDS, ":updatedAt": nowMs,
          },
          ReturnValues: "ALL_NEW",
        }));
        if (!response.Attributes) throw new Error("Missing claimed session attributes");
        return response.Attributes as ThreeShotSessionItem;
      } catch (error) {
        if (isConditionalCheckFailedError(error)) return null;
        throw error;
      }
    },
    async assertLease(photoId, leaseToken, nowMs) {
      checkIdentity(photoId, leaseToken);
      const session = await get(photoId);
      if (!isLiveSession(session, nowMs) || session.status !== "processing"
        || session.leaseToken !== leaseToken || !Number.isFinite(session.leaseExpiresAt)
        || session.leaseExpiresAt! <= epochSeconds(nowMs)) {
        throw new LeaseLostError();
      }
    },
    async finish(photoId, leaseToken, result, nowMs) {
      checkIdentity(photoId, leaseToken);
      const transition = result.status === "done"
        ? { status: "done" as const, verdict: result.verdict, finalKey: result.key }
        : { status: "error" as const, errorCode: result.code, errorMessage: result.message };
      const outcome = await setStatus({
        tableName, photoId, client: ddb, nowMs, leaseToken, ...transition,
      });
      return outcome.updated;
    },
  };
}
