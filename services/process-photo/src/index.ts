import type { S3Event, Context } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { createThreeShotHandler, type SessionProcessorDependencies } from '../../../shared/lib/index.js';
import { getProcessorConfig } from './config.js';
import { readSessionRawPhoto, saveFinalJpegToS3 } from './s3.js';
import { processSessionPipeline, validateSessionRawPhoto } from './session-pipeline.js';
import { getProcessorSessionStore } from './dynamodb.js';
import { notifySessionResult } from './websocket.js';
import type { ProcessorConfig } from './types.js';

/** Binds the Sharp-only service adapters to the common recovery coordinator. */
export function createProcessPhotoHandler(
  config: ProcessorConfig,
  overrides: Partial<SessionProcessorDependencies> = {},
): (event: S3Event, context?: Context) => Promise<void> {
  const nowMs = overrides.nowMs ?? Date.now;
  return createThreeShotHandler({
    bucket: config.bucketName,
    store: overrides.store ?? getProcessorSessionStore(config.tableName),
    readAndValidateRaw: async ({ bucket, key, analysis }) => {
      const image = await readSessionRawPhoto(bucket, key);
      await validateSessionRawPhoto(image, analysis);
      return image;
    },
    render: async (input) => (await processSessionPipeline(input)).jpegBuffer,
    writeFinal: (input) => saveFinalJpegToS3(input),
    notify: (photoId, message) => notifySessionResult({
      tableName: config.tableName, wsEndpoint: config.wsEndpoint, photoId, message, nowMs: nowMs(),
    }),
    nowMs,
    newLeaseToken: randomUUID,
    ...overrides,
  });
}

export async function handler(event: S3Event, context?: Context): Promise<void> {
  const config = getProcessorConfig();
  if (!event || !Array.isArray(event.Records)) return;
  await createProcessPhotoHandler(config)(event, context);
}
