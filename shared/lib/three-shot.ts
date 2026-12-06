import type { Context, S3Event } from "aws-lambda";
import { buildFinalPhotoKey, buildRawShotKey, parseRawShotKey, validateEventId } from "./photo-id.js";
import { terminalSessionMessage } from "./notify-kiosk.js";
import { isLiveSession, LeaseLostError, type SessionStore } from "./session-store.js";
import {
  isVerdict, type ErrorCode, type FaceAnalysis, type KioskMessage,
  type NotifyKioskResult, type ShotIndex, type ShotKey, type ThreeShotSessionItem, type Verdict,
} from "./types.js";

const INDICES = [1, 2, 3] as const;

/** Only validated permanent input/asset failures may close a session. */
export class TerminalInputError extends Error {
  constructor(public readonly code: ErrorCode, message: string) {
    super(message);
    this.name = "TerminalInputError";
  }
}

export interface SessionShot {
  index: ShotIndex;
  image: Buffer;
  analysis: FaceAnalysis;
}

export interface SessionRenderInput {
  shots: readonly [SessionShot, SessionShot, SessionShot];
  verdict: Verdict;
  bucket: string;
  eventId: string;
}

export interface SessionProcessorDependencies {
  bucket: string;
  store: SessionStore;
  readAndValidateRaw(input: { bucket: string; key: string; analysis: FaceAnalysis }): Promise<Buffer>;
  render(input: SessionRenderInput): Promise<Buffer>;
  /**
   * Create-only final PUT. An existing object is a successful retry only after
   * verifying its session identity/verdict. Never overwrite on 412. DynamoDB
   * fencing alone cannot prevent a delayed S3 request from another worker.
   */
  writeFinal(input: {
    bucket: string; photoId: string; jpegBuffer: Buffer; verdict: Verdict; ifNoneMatch: "*";
  }): Promise<string>;
  /** Must read the latest connection immediately before delivery; 410 is benign. */
  notify(photoId: string, message: KioskMessage): Promise<NotifyKioskResult>;
  nowMs(): number;
  newLeaseToken(): string;
}

function hasAllReceipts(session: ThreeShotSessionItem): boolean {
  return session.receivedShots instanceof Set
    && INDICES.every((index) => session.receivedShots!.has(String(index) as ShotKey));
}

function assertAcceptedInputs(session: ThreeShotSessionItem): asserts session is ThreeShotSessionItem & { verdict: Verdict } {
  if (!validateEventId(session.eventId) || !isVerdict(session.verdict)) {
    throw new TerminalInputError("INVALID_ANALYSIS", "Session analysis or event is incomplete");
  }
  for (const index of INDICES) {
    const shot = session.shots?.[String(index) as ShotKey];
    if (!shot?.analysis || !/^[a-f0-9]{64}$/.test(shot.analysisHash)) {
      throw new TerminalInputError("INVALID_ANALYSIS", "An accepted capture analysis is missing");
    }
    if (!Number.isFinite(shot.analysis.smileRatio) || shot.analysis.smileRatio < 0 || shot.analysis.smileRatio > 5) {
      throw new TerminalInputError("INVALID_ANALYSIS", "An accepted capture ratio is invalid");
    }
  }
  const mean = (session.shots["1"]!.analysis.smileRatio
    + session.shots["2"]!.analysis.smileRatio + session.shots["3"]!.analysis.smileRatio) / 3;
  if (!Number.isFinite(session.smileRatio) || session.smileRatio !== mean) {
    throw new TerminalInputError("INVALID_ANALYSIS", "Aggregate capture analysis is inconsistent");
  }
}

export function createThreeShotHandler(
  deps: SessionProcessorDependencies,
): (event: S3Event, context?: Context) => Promise<void> {
  if (!deps.bucket.trim()) throw new RangeError("Missing expected photo bucket");

  async function replay(photoId: string): Promise<boolean> {
    const session = await deps.store.get(photoId);
    if (!isLiveSession(session, deps.nowMs())) return false;
    const message = terminalSessionMessage(session);
    if (!message) return false;
    await deps.notify(photoId, message);
    return true;
  }

  async function process(photoId: string, index: ShotIndex): Promise<void> {
    await deps.store.recordReceipt(photoId, index, deps.nowMs());
    const current = await deps.store.get(photoId);
    if (!isLiveSession(current, deps.nowMs())) return;
    if (current.status === "done" || current.status === "error") {
      await replay(photoId);
      return;
    }
    if (!hasAllReceipts(current)) return;
    const leaseToken = deps.newLeaseToken();
    const session = await deps.store.claim(photoId, leaseToken, deps.nowMs());
    if (!session) {
      if (await replay(photoId)) return;
      // A concurrent finalizer may have crashed. Keep this delivery retryable.
      throw new LeaseLostError();
    }

    let jpegBuffer: Buffer;
    try {
      assertAcceptedInputs(session);
      const shots: SessionShot[] = [];
      for (const shotIndex of INDICES) {
        const analysis = session.shots[String(shotIndex) as ShotKey]!.analysis;
        const image = await deps.readAndValidateRaw({
          bucket: deps.bucket, key: buildRawShotKey(photoId, shotIndex), analysis,
        });
        shots.push({ index: shotIndex, image, analysis });
      }
      jpegBuffer = await deps.render({
        shots: shots as [SessionShot, SessionShot, SessionShot], verdict: session.verdict,
        bucket: deps.bucket, eventId: session.eventId,
      });
    } catch (error) {
      if (!(error instanceof TerminalInputError)) throw error;
      const result: KioskMessage = {
        schemaVersion: 2, status: "error", code: error.code, message: error.message,
      };
      if (!await deps.store.finish(photoId, leaseToken, result, deps.nowMs())) throw new LeaseLostError();
      await deps.notify(photoId, result);
      return;
    }

    await deps.store.assertLease(photoId, leaseToken, deps.nowMs());
    const key = await deps.writeFinal({
      bucket: deps.bucket, photoId, jpegBuffer, verdict: session.verdict!, ifNoneMatch: "*",
    });
    if (key !== buildFinalPhotoKey(photoId)) throw new Error("Final writer returned a noncanonical key");
    const result: KioskMessage = { schemaVersion: 2, status: "done", key, verdict: session.verdict! };
    if (!await deps.store.finish(photoId, leaseToken, result, deps.nowMs())) throw new LeaseLostError();
    // Deliberately outside input-error handling: notification failure cannot demote done.
    await deps.notify(photoId, result);
  }

  return async (event, _context) => {
    for (const record of event.Records ?? []) {
      if (record.eventSource !== "aws:s3" || !record.eventName?.startsWith("ObjectCreated:")
        || record.s3?.bucket?.name !== deps.bucket) continue;
      const shot = parseRawShotKey(record.s3?.object?.key);
      if (!shot) continue;
      await process(shot.photoId, shot.index);
    }
  };
}
