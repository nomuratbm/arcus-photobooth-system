import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import type { S3Event } from 'aws-lambda';
import { handler } from '../src/index.js';
import * as s3Module from '../src/s3.js';
import * as bedrockModule from '../src/bedrock.js';
import * as dynamodbModule from '../src/dynamodb.js';
import * as websocketModule from '../src/websocket.js';
import * as pipeline from '../src/session-pipeline.js';
import { LeaseLostError, TerminalInputError, type SessionStore, type ThreeShotSessionItem } from '../../../shared/lib/index.js';

vi.mock('../src/s3.js', async () => ({
  ...await vi.importActual<any>('../src/s3.js'),
  readSessionRawPhoto: vi.fn(), saveFinalJpegToS3: vi.fn(), writeCutoutToS3: vi.fn(),
}));
vi.mock('../src/bedrock.js', () => ({ removeBackgroundWithBedrock: vi.fn() }));
vi.mock('../src/dynamodb.js', () => ({
  getProcessorSessionStore: vi.fn(), incrementShotCount: vi.fn(), updatePhotoStatus: vi.fn(),
}));
vi.mock('../src/websocket.js', () => ({ notifySessionResult: vi.fn() }));
vi.mock('../src/session-pipeline.js', async () => ({
  ...await vi.importActual<any>('../src/session-pipeline.js'), processSessionPipeline: vi.fn(),
}));

const ID = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';
let now: number;
let session: ThreeShotSessionItem;
let store: SessionStore;
let images: Buffer[];
beforeAll(async () => {
  images = await Promise.all(['red', 'green', 'blue'].map((background) =>
    sharp({ create: { width: 100, height: 100, channels: 3, background } }).jpeg().toBuffer()));
});
beforeEach(() => {
  vi.resetAllMocks();
  now = 1700000000000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubEnv('BUCKET_NAME', 'test-bucket'); vi.stubEnv('TABLE_NAME', 'test-table');
  vi.stubEnv('WS_ENDPOINT', 'https://test-ws.execute-api.ap-southeast-1.amazonaws.com/dev');
  const shot = () => ({ analysisHash: 'a'.repeat(64), analysis: {
    width: 100, height: 100, smileRatio: 0.8, faces: [{
      box: { x: 0, y: 0, width: 100, height: 100 }, confidence: 1,
      leftEye: { x: 25, y: 30 }, rightEye: { x: 75, y: 30 }, nose: { x: 50, y: 50 },
      mouthLeft: { x: 20, y: 70 }, mouthRight: { x: 80, y: 70 },
    }],
  } });
  session = { schemaVersion: 2, photoId: ID, eventId: 'default', status: 'connected', ttl: now / 1000 + 3600,
    shots: { '1': shot(), '2': shot(), '3': shot() }, smileRatio: (0.8 + 0.8 + 0.8) / 3, verdict: 'nice' };
  store = {
    get: vi.fn(async () => structuredClone(session)),
    recordReceipt: vi.fn(async (_id, index) => {
      if (session.status === 'connected' || session.status === 'processing') {
        (session.receivedShots ??= new Set()).add(String(index) as '1' | '2' | '3');
      }
    }),
    claim: vi.fn(async (_id, token) => {
      if (session.status === 'processing' && session.leaseExpiresAt! > now / 1000) return null;
      session.status = 'processing'; session.leaseToken = token; session.leaseExpiresAt = now / 1000 + 45;
      return structuredClone(session);
    }),
    assertLease: vi.fn(async () => {}),
    finish: vi.fn(async (_id, _token, message) => {
      session.status = message.status;
      if (message.status === 'done') session.finalKey = message.key;
      else { session.errorCode = message.code; session.error = message.message; }
      return true;
    }),
  };
  vi.mocked(dynamodbModule.getProcessorSessionStore).mockReturnValue(store);
  vi.mocked(s3Module.readSessionRawPhoto).mockImplementation(async (_bucket, key) => images[Number(key.at(-5)) - 1]);
  vi.mocked(s3Module.saveFinalJpegToS3).mockResolvedValue(`final/${ID}.jpg`);
  vi.mocked(pipeline.processSessionPipeline).mockResolvedValue({ jpegBuffer: Buffer.from('final'), width: 1200, height: 1600, verdict: 'nice' });
  vi.mocked(websocketModule.notifySessionResult).mockResolvedValue({ delivered: false, reason: 'no_connection' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function createS3Event(key: string, bucket = 'test-bucket'): S3Event {
  return {
    Records: [
      {
        eventVersion: '2.1',
        eventSource: 'aws:s3',
        awsRegion: 'ap-southeast-1',
        eventTime: new Date().toISOString(),
        eventName: 'ObjectCreated:Put',
        userIdentity: { principalId: 'AWS' },
        requestParameters: { sourceIPAddress: '127.0.0.1' },
        responseElements: { 'x-amz-request-id': 'req', 'x-amz-id-2': 'req2' },
        s3: {
          s3SchemaVersion: '1.0',
          configurationId: 'conf',
          bucket: {
            name: bucket,
            ownerIdentity: { principalId: 'owner' },
            arn: `arn:aws:s3:::${bucket}`,
          },
          object: {
            key,
            size: 1024,
            eTag: 'etag',
            sequencer: '1',
          },
        },
      },
    ],
  };
}

const shotEvent = (index: number) => createS3Event(`raw/${ID}/${index}.jpg`);
const complete = async () => { for (const i of [1, 2, 3]) await handler(shotEvent(i)); };

describe('Sharp-only schema-2 handler', () => {
  it('collects duplicate/out-of-order receipts, renders once in index order, and notifies after done', async () => {
    await handler(shotEvent(3)); await handler(shotEvent(1)); await handler(shotEvent(1));
    expect(session.status).toBe('connected');
    expect(s3Module.readSessionRawPhoto).not.toHaveBeenCalled();
    await handler(shotEvent(2));
    const input = vi.mocked(pipeline.processSessionPipeline).mock.calls[0][0];
    expect(input.shots.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(input.shots.map((s) => s.image)).toEqual(images);
    expect(input.verdict).toBe('nice');
    expect(s3Module.saveFinalJpegToS3).toHaveBeenCalledWith({ bucket: 'test-bucket', photoId: ID,
      jpegBuffer: Buffer.from('final'), verdict: 'nice', ifNoneMatch: '*' });
    expect(session.status).toBe('done');
    expect(vi.mocked(store.finish).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(websocketModule.notifySessionResult).mock.invocationCallOrder[0]);
    expect(websocketModule.notifySessionResult).toHaveBeenCalledWith(expect.objectContaining({
      photoId: ID, message: { schemaVersion: 2, status: 'done', key: `final/${ID}.jpg`, verdict: 'nice' },
    }));
    await handler(shotEvent(3));
    expect(pipeline.processSessionPipeline).toHaveBeenCalledTimes(1);
    expect(bedrockModule.removeBackgroundWithBedrock).not.toHaveBeenCalled();
    expect(s3Module.writeCutoutToS3).not.toHaveBeenCalled();
    expect(dynamodbModule.incrementShotCount).not.toHaveBeenCalled();
    expect(dynamodbModule.updatePhotoStatus).not.toHaveBeenCalled();
  });

  it('filters malformed keys, other buckets, private outputs, and non-create events', async () => {
    for (const key of [`final/${ID}.jpg`, `work/${ID}/1.png`, `raw/${ID}.jpg`, `raw/${ID}/4.jpg`,
      `raw/${ID.toUpperCase()}/1.jpg`, 'raw/%ZZ/1.jpg', `raw/${ID}/1.png`]) await handler(createS3Event(key));
    await handler(createS3Event(`raw/${ID}/1.jpg`, 'wrong-bucket'));
    const event = shotEvent(1); event.Records[0].eventName = 'ObjectRemoved:Delete'; await handler(event);
    await handler({} as S3Event);
    expect(store.recordReceipt).not.toHaveBeenCalled();
    expect(s3Module.readSessionRawPhoto).not.toHaveBeenCalled();
  });

  it('does not process expired or legacy sessions', async () => {
    session.ttl = now / 1000; await complete();
    session.ttl += 3600; delete (session as { schemaVersion?: number }).schemaVersion;
    await complete();
    expect(pipeline.processSessionPipeline).not.toHaveBeenCalled();
  });

  it('closes missing analysis and malformed JPEG inputs with typed errors', async () => {
    delete session.shots['2']; await complete();
    expect(session).toMatchObject({ status: 'error', errorCode: 'INVALID_ANALYSIS' });
    expect(s3Module.saveFinalJpegToS3).not.toHaveBeenCalled();
  });

  it('persists bad JPEG errors without leaking decoder details', async () => {
    vi.mocked(s3Module.readSessionRawPhoto).mockResolvedValue(Buffer.from('not-jpeg'));
    await complete();
    expect(session).toMatchObject({ status: 'error', errorCode: 'INVALID_ANALYSIS' });
    expect(session.error).toBe('Capture is not a decodable bounded JPEG');
  });

  it('persists a missing asset error without converting infrastructure errors', async () => {
    vi.mocked(pipeline.processSessionPipeline).mockRejectedValue(new TerminalInputError('ASSET_MISSING', 'Missing frame'));
    await complete();
    expect(session).toMatchObject({ status: 'error', errorCode: 'ASSET_MISSING' });
  });

  it('retries transient reads using the original event after lease expiry', async () => {
    vi.mocked(s3Module.readSessionRawPhoto).mockRejectedValueOnce(new Error('S3 unavailable'));
    await expect(complete()).rejects.toThrow('S3 unavailable');
    expect(session.status).toBe('processing');
    await expect(handler(shotEvent(3))).rejects.toBeInstanceOf(LeaseLostError);
    now += 45000; await handler(shotEvent(3));
    expect(session.status).toBe('done');
  });

  it('preserves done and retries notification without rerendering', async () => {
    vi.mocked(websocketModule.notifySessionResult).mockRejectedValueOnce(new Error('delivery failed'));
    await expect(complete()).rejects.toThrow('delivery failed');
    expect(session.status).toBe('done');
    await handler(shotEvent(3));
    expect(pipeline.processSessionPipeline).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledTimes(1);
  });

  it('requires the bucket, table, and HTTPS management endpoint but no inference configuration', async () => {
    vi.stubEnv('BEDROCK_MODEL_ID', ''); vi.stubEnv('BEDROCK_REGION', '');
    await handler(shotEvent(1));
    vi.stubEnv('BUCKET_NAME', ''); await expect(handler(shotEvent(1))).rejects.toThrow('Missing required');
    vi.stubEnv('BUCKET_NAME', 'test-bucket'); vi.stubEnv('WS_ENDPOINT', 'wss://invalid');
    await expect(handler(shotEvent(1))).rejects.toThrow('HTTPS');
  });
});
