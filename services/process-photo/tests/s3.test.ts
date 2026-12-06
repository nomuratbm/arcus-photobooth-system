import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  FINAL_CACHE_CONTROL,
  isValidPhotoId,
  buildRawPhotoKey,
  parseRawPhotoKey,
  buildFinalPhotoKey,
  buildCutoutKey,
  readPhotoFromS3,
  readRawPhotoFromS3,
  readSessionRawPhoto,
  saveFinalJpegToS3,
  writeFinalPhotoToS3,
  resetS3Client,
} from '../src/s3.js';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ProcessingError, type Verdict } from '../src/types.js';

const VALID_PHOTO_ID = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';

vi.mock('@aws-sdk/client-s3', async () => {
  const actual = await vi.importActual<any>('@aws-sdk/client-s3');
  return {
    ...actual,
    S3Client: vi.fn(),
    GetObjectCommand: vi.fn((args) => ({ ...args, _type: 'GetObjectCommand' })),
    PutObjectCommand: vi.fn((args) => ({ ...args, _type: 'PutObjectCommand' })),
    HeadObjectCommand: vi.fn((args) => ({ ...args, _type: 'HeadObjectCommand' })),
  };
});

describe('S3 Key Utilities', () => {
  it('parses valid raw shot key', () => {
    const res = parseRawPhotoKey('raw/session-uuid-123/2.jpg');
    expect(res).toEqual({ sessionId: 'session-uuid-123', index: 2 });
  });

  it('handles urlencoded raw shot key', () => {
    const res = parseRawPhotoKey('raw/session%20with+spaces/1.jpg');
    expect(res).toEqual({ sessionId: 'session with spaces', index: 1 });
  });

  it('rejects keys from final/ and work/ (safety prevention of recursive Lambda loops)', () => {
    expect(parseRawPhotoKey('final/session-uuid-123.jpg')).toBeNull();
    expect(parseRawPhotoKey('work/session-uuid-123/1.png')).toBeNull();
  });

  it('rejects keys outside raw/{sessionId}/{index} pattern', () => {
    expect(parseRawPhotoKey('assets/frames/default/frame1.png')).toBeNull();
    expect(parseRawPhotoKey('raw/')).toBeNull();
    expect(parseRawPhotoKey('raw/session.jpg')).toBeNull();
    expect(parseRawPhotoKey('raw/session/0.jpg')).toBeNull();
    expect(parseRawPhotoKey('raw/session/abc.jpg')).toBeNull();
    expect(parseRawPhotoKey('some-other-prefix/photo.jpg')).toBeNull();
  });

  it('builds final photo key correctly', () => {
    expect(buildFinalPhotoKey('session-123')).toBe('final/session-123.jpg');
  });

  it('builds cutout key correctly', () => {
    expect(buildCutoutKey('session-123', 3)).toBe('work/session-123/3.png');
  });
});

describe('S3 Read & Write Operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetS3Client();
  });

  it('reads photo buffer from S3', async () => {
    const mockBytes = new Uint8Array([1, 2, 3, 4]);
    const mockSend = vi.fn().mockResolvedValue({
      Body: {
        transformToByteArray: vi.fn().mockResolvedValue(mockBytes),
      },
    });

    (S3Client as any).mockImplementation(() => ({
      send: mockSend,
    }));

    const result = await readPhotoFromS3('my-bucket', 'raw/photo.jpg');
    expect(Buffer.compare(result, Buffer.from(mockBytes))).toBe(0);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'my-bucket',
        Key: 'raw/photo.jpg',
      })
    );
  });

  it('writes final photo to S3 with ContentType image/jpeg', async () => {
    const mockSend = vi.fn().mockResolvedValue({});
    (S3Client as any).mockImplementation(() => ({
      send: mockSend,
    }));

    const imageBuffer = Buffer.from([10, 20, 30]);
    const finalKey = await writeFinalPhotoToS3('my-bucket', 'photo-789', imageBuffer);

    expect(finalKey).toBe('final/photo-789.jpg');
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'my-bucket',
        Key: 'final/photo-789.jpg',
        Body: imageBuffer,
        ContentType: 'image/jpeg',
        CacheControl: 'public, max-age=300',
      })
    );
  });
});

describe('v2 Raw Photo S3 Key & Retrieval (raw/{photoId}.jpg)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetS3Client();
  });

  it('validates lowercase UUID v4 photoIds and constructs raw/{photoId}.jpg keys', () => {
    expect(isValidPhotoId(VALID_PHOTO_ID)).toBe(true);
    expect(buildRawPhotoKey(VALID_PHOTO_ID)).toBe(`raw/${VALID_PHOTO_ID}.jpg`);

    for (const badId of [
      '',
      VALID_PHOTO_ID.toUpperCase(),
      '00000000-0000-0000-0000-000000000000',
      'a1b2c3d4-e5f6-1a1b-8c2d-3e4f5a6b7c8d',
      'a1b2c3d4-e5f6-4a1b-0c2d-3e4f5a6b7c8d',
      `../${VALID_PHOTO_ID}`,
      `raw/${VALID_PHOTO_ID}`,
      'not-a-uuid',
    ]) {
      expect(isValidPhotoId(badId)).toBe(false);
      expect(() => buildRawPhotoKey(badId)).toThrow(ProcessingError);
    }
  });

  it('downloads raw/{photoId}.jpg via readRawPhotoFromS3 using existing S3Client singleton', async () => {
    const mockBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const mockSend = vi.fn().mockResolvedValue({
      Body: {
        transformToByteArray: vi.fn().mockResolvedValue(mockBytes),
      },
    });
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const buf = await readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID);
    await readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID);

    expect(Buffer.compare(buf, Buffer.from(mockBytes))).toBe(0);
    expect(S3Client).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'arcus-bucket',
        Key: `raw/${VALID_PHOTO_ID}.jpg`,
      })
    );
  });

  it('rejects missing S3 objects (NoSuchKey / 404) and wraps generic S3 failures with context', async () => {
    const noSuchKeyErr = Object.assign(new Error('The specified key does not exist.'), {
      name: 'NoSuchKey',
      $metadata: { httpStatusCode: 404 },
    });
    const http404Err = Object.assign(new Error('Not Found'), {
      name: 'UnknownError',
      $metadata: { httpStatusCode: 404 },
    });
    const accessDeniedErr = Object.assign(new Error('Access Denied'), {
      name: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    });
    const mockSend = vi
      .fn()
      .mockRejectedValueOnce(noSuchKeyErr)
      .mockRejectedValueOnce(http404Err)
      .mockRejectedValueOnce(accessDeniedErr);
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    await expect(readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining(`s3://arcus-bucket/raw/${VALID_PHOTO_ID}.jpg`),
    });

    await expect(readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining('NoSuchKey'),
    });

    await expect(readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining('Access Denied'),
    });
  });

  it('rejects empty S3 response bodies and 0-byte objects', async () => {
    const mockSend = vi
      .fn()
      .mockResolvedValueOnce({ Body: undefined })
      .mockResolvedValueOnce({
        Body: {
          transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array(0)),
        },
      });
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    await expect(readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining('empty body'),
    });

    await expect(readRawPhotoFromS3('arcus-bucket', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
      message: expect.stringContaining('empty (0 bytes)'),
    });
  });

  it('rejects empty bucket or key before calling S3', async () => {
    const mockSend = vi.fn();
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    await expect(readRawPhotoFromS3('', VALID_PHOTO_ID)).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
    });
    await expect(readPhotoFromS3('arcus-bucket', '  ')).rejects.toMatchObject({
      name: 'ProcessingError',
      code: 'INTERNAL',
      stage: 's3-download',
    });

    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('v2 Final JPEG Upload with Verdict Metadata (final/{photoId}.jpg)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetS3Client();
  });

  it('A, B & D. uploads final JPEG to final/{photoId}.jpg with ContentType, CacheControl, and verdict Metadata', async () => {
    const mockSend = vi.fn().mockResolvedValue({});
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const jpegBody = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    for (const verdict of ['nice', 'naughty'] as const) {
      const key = await saveFinalJpegToS3({
        bucket: 'arcus-bucket',
        photoId: VALID_PHOTO_ID,
        jpegBuffer: jpegBody,
        verdict,
      });

      expect(key).toBe(`final/${VALID_PHOTO_ID}.jpg`);
      expect(key.endsWith('.jpg')).toBe(true);
      expect(mockSend).toHaveBeenLastCalledWith(
        expect.objectContaining({
          Bucket: 'arcus-bucket',
          Key: `final/${VALID_PHOTO_ID}.jpg`,
          Body: jpegBody,
          ContentType: 'image/jpeg',
          CacheControl: FINAL_CACHE_CONTROL,
          Metadata: { verdict, photoid: VALID_PHOTO_ID, schemaversion: '2' },
          IfNoneMatch: '*',
        })
      );
    }

    expect(FINAL_CACHE_CONTROL).toBe('public, max-age=300');

    // 4-arg writeFinalPhotoToS3 delegates to the same v2 upload contract
    const viaWrite = await writeFinalPhotoToS3(
      'arcus-bucket',
      VALID_PHOTO_ID,
      jpegBody,
      'nice'
    );
    expect(viaWrite).toBe(`final/${VALID_PHOTO_ID}.jpg`);
  });

  it('C. targets the same deterministic key using create-only conditional writes', async () => {
    const mockSend = vi.fn().mockResolvedValue({});
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const jpeg1 = Buffer.from([0xff, 0xd8, 0x01]);
    const jpeg2 = Buffer.from([0xff, 0xd8, 0x02]);

    const key1 = await saveFinalJpegToS3({
      bucket: 'arcus-bucket',
      photoId: VALID_PHOTO_ID,
      jpegBuffer: jpeg1,
      verdict: 'nice',
    });
    const key2 = await saveFinalJpegToS3({
      bucket: 'arcus-bucket',
      photoId: VALID_PHOTO_ID,
      jpegBuffer: jpeg2,
      verdict: 'nice',
    });

    expect(key1).toBe(`final/${VALID_PHOTO_ID}.jpg`);
    expect(key2).toBe(key1);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0][0].Key).toBe(`final/${VALID_PHOTO_ID}.jpg`);
    expect(mockSend.mock.calls[1][0].Key).toBe(`final/${VALID_PHOTO_ID}.jpg`);
    expect(mockSend.mock.calls.every(([command]) => command.IfNoneMatch === '*')).toBe(true);
  });

  it('recovers a 412 only after HEAD confirms this schema-2 session and verdict', async () => {
    const send = vi.fn().mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } }).mockResolvedValueOnce({
      Metadata: { verdict: 'nice', photoid: VALID_PHOTO_ID, schemaversion: '2' },
      ContentType: 'image/jpeg', CacheControl: FINAL_CACHE_CONTROL, ContentLength: 100,
    });
    const key = await saveFinalJpegToS3({ bucket: 'arcus-bucket', photoId: VALID_PHOTO_ID,
      jpegBuffer: Buffer.from('retry'), verdict: 'nice' }, { send });
    expect(key).toBe(`final/${VALID_PHOTO_ID}.jpg`);
    expect(send.mock.calls.map(([command]) => command._type)).toEqual(['PutObjectCommand', 'HeadObjectCommand']);
  });

  it.each(['verdict', 'photoid', 'schemaversion', 'ContentType', 'ContentLength', 'CacheControl'])(
    'never overwrites or accepts an existing object with mismatched %s', async (field) => {
      const existing: Record<string, any> = {
        Metadata: { verdict: 'nice', photoid: VALID_PHOTO_ID, schemaversion: '2' },
        ContentType: 'image/jpeg', CacheControl: FINAL_CACHE_CONTROL, ContentLength: 100,
      };
      if (field in existing.Metadata) existing.Metadata[field] = 'wrong';
      else existing[field] = field === 'ContentLength' ? 0 : 'wrong';
      const send = vi.fn().mockRejectedValueOnce({ name: 'PreconditionFailed' }).mockResolvedValueOnce(existing);
      await expect(saveFinalJpegToS3({ bucket: 'arcus-bucket', photoId: VALID_PHOTO_ID,
        jpegBuffer: Buffer.from('retry'), verdict: 'nice' }, { send })).rejects.toThrow('does not match');
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it('throws retryable conflict and HEAD failures without an unconditional PUT fallback', async () => {
    const input = { bucket: 'arcus-bucket', photoId: VALID_PHOTO_ID, jpegBuffer: Buffer.from('retry'), verdict: 'nice' as const };
    const conflict = vi.fn().mockRejectedValue({ $metadata: { httpStatusCode: 409 } });
    await expect(saveFinalJpegToS3(input, { send: conflict })).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(conflict).toHaveBeenCalledTimes(1);
    const denied = new Error('HEAD denied');
    const send = vi.fn().mockRejectedValueOnce({ name: 'PreconditionFailed' }).mockRejectedValueOnce(denied);
    await expect(saveFinalJpegToS3(input, { send })).rejects.toBe(denied);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('reads strict indexed JPEG keys and leaves infrastructure failures retryable', async () => {
    const send = vi.fn().mockResolvedValue({ Body: Buffer.from('jpeg') });
    expect(await readSessionRawPhoto('arcus-bucket', `raw/${VALID_PHOTO_ID}/1.jpg`, { send })).toEqual(Buffer.from('jpeg'));
    for (const key of [`raw/${VALID_PHOTO_ID}.jpg`, `raw/${VALID_PHOTO_ID}/4.jpg`, 'raw/%ZZ/1.jpg', 'work/x/1.png']) {
      await expect(readSessionRawPhoto('arcus-bucket', key, { send })).rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
    }
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce({ Body: Buffer.alloc(0) });
    await expect(readSessionRawPhoto('arcus-bucket', `raw/${VALID_PHOTO_ID}/1.jpg`, { send }))
      .rejects.toMatchObject({ code: 'INVALID_ANALYSIS' });
    const error = new Error('S3 unavailable'); send.mockRejectedValueOnce(error);
    await expect(readSessionRawPhoto('arcus-bucket', `raw/${VALID_PHOTO_ID}/1.jpg`, { send })).rejects.toBe(error);
  });

  it('E. rejects missing/invalid bucket, photoId, JPEG buffer, or verdict before calling S3', async () => {
    const mockSend = vi.fn();
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const validJpeg = Buffer.from([0xff, 0xd8, 0xff]);

    await expect(
      saveFinalJpegToS3({ bucket: '', photoId: VALID_PHOTO_ID, jpegBuffer: validJpeg, verdict: 'nice' })
    ).rejects.toMatchObject({ code: 'INTERNAL', stage: 's3-upload' });

    for (const badId of ['', 'not-a-uuid', `../${VALID_PHOTO_ID}`, VALID_PHOTO_ID.toUpperCase()]) {
      await expect(
        saveFinalJpegToS3({ bucket: 'arcus-bucket', photoId: badId, jpegBuffer: validJpeg, verdict: 'nice' })
      ).rejects.toMatchObject({ code: 'INVALID_ANALYSIS', stage: 's3-upload' });
    }

    await expect(
      saveFinalJpegToS3({ bucket: 'arcus-bucket', photoId: VALID_PHOTO_ID, jpegBuffer: Buffer.alloc(0), verdict: 'nice' })
    ).rejects.toMatchObject({ code: 'INTERNAL', stage: 's3-upload' });

    await expect(
      saveFinalJpegToS3({
        bucket: 'arcus-bucket',
        photoId: VALID_PHOTO_ID,
        jpegBuffer: null as unknown as Buffer,
        verdict: 'nice',
      })
    ).rejects.toMatchObject({ code: 'INTERNAL', stage: 's3-upload' });

    for (const badVerdict of [undefined, '', 'maybe']) {
      await expect(
        saveFinalJpegToS3({
          bucket: 'arcus-bucket',
          photoId: VALID_PHOTO_ID,
          jpegBuffer: validJpeg,
          verdict: badVerdict as Verdict,
        })
      ).rejects.toMatchObject({ code: 'INVALID_ANALYSIS', stage: 's3-upload' });
    }

    expect(mockSend).not.toHaveBeenCalled();
  });

  it('F. propagates S3 permission, network, and generic upload failures with context', async () => {
    const accessDenied = Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
    const networkErr = Object.assign(new Error('ECONNRESET'), { name: 'NetworkingError' });
    const genericErr = new Error('Internal S3 error');

    const mockSend = vi
      .fn()
      .mockRejectedValueOnce(accessDenied)
      .mockRejectedValueOnce(networkErr)
      .mockRejectedValueOnce(genericErr);
    (S3Client as any).mockImplementation(() => ({ send: mockSend }));

    const jpegBody = Buffer.from([0xff, 0xd8, 0xff]);

    for (const expectedText of ['Access Denied', 'ECONNRESET', 'Internal S3 error']) {
      await expect(
        saveFinalJpegToS3({
          bucket: 'arcus-bucket',
          photoId: VALID_PHOTO_ID,
          jpegBuffer: jpegBody,
          verdict: 'naughty',
        })
      ).rejects.toMatchObject({
        name: 'ProcessingError',
        code: 'INTERNAL',
        stage: 's3-upload',
        message: expect.stringContaining(expectedText),
      });
    }
  });
});
