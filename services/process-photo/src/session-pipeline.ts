import sharp, { type Metadata } from 'sharp';
import { TerminalInputError, validateEventId, isVerdict } from '../../../shared/lib/index.js';
import type { FaceAnalysis, SessionRenderInput, Verdict } from '../../../shared/lib/index.js';
import { evaluateFace } from '../../../shared/scoring/index.js';
import { normalizeRawPhoto, validateFaceAnalysis } from './normalize.js';
import { applyHats, applyFrame, loadComposeAssets, isComposeError } from './compose/index.js';
import type { ComposeAssets } from './compose/index.js';
import { composeSessionPhotos, SESSION_SIZE } from './session-layout.js';
import type { NormalizedPhotoResult } from './types.js';

export type SessionPipelineInput = SessionRenderInput;
export type { SessionShot } from '../../../shared/lib/index.js';
export interface SessionPipelineResult {
  jpegBuffer: Buffer;
  width: 1200;
  height: 3600;
  verdict: Verdict;
}
export const MAX_SESSION_IMAGE_PIXELS = 32_000_000;

/** Validate dimensions before any full decode; landmarks describe the upright uploaded JPEG. */
export async function validateSessionRawPhoto(image: Buffer, analysis: FaceAnalysis): Promise<void> {
  try {
    validateFaceAnalysis(analysis);
  } catch {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Stored capture analysis is malformed');
  }
  if (analysis.faces.length === 0) throw new TerminalInputError('NO_FACE', 'Capture has no faces');
  if (analysis.faces.length > 20 || !analysis.faces.some((face) => evaluateFace(face).isUsable)
    || !Number.isInteger(analysis.width) || !Number.isInteger(analysis.height)
    || analysis.width > 16384 || analysis.height > 16384
    || analysis.width * analysis.height > MAX_SESSION_IMAGE_PIXELS) {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Capture analysis exceeds bounds or has no usable pose');
  }
  let meta: Metadata;
  try {
    if (!Buffer.isBuffer(image) || image.length === 0) throw new Error('Empty capture');
    meta = await sharp(image, { limitInputPixels: MAX_SESSION_IMAGE_PIXELS }).metadata();
  } catch {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Capture is not a decodable bounded JPEG');
  }
  const swap = (meta.orientation ?? 1) >= 5;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;
  if (meta.format !== 'jpeg' || (meta.pages ?? 1) !== 1 || !width || !height
    || width > 16384 || height > 16384 || width * height > MAX_SESSION_IMAGE_PIXELS
    || width !== analysis.width || height !== analysis.height) {
    throw new TerminalInputError('INVALID_ANALYSIS', 'JPEG dimensions do not match the accepted capture analysis');
  }
}

export async function normalizeSessionShot(image: Buffer, analysis: FaceAnalysis): Promise<NormalizedPhotoResult> {
  await validateSessionRawPhoto(image, analysis);
  try {
    return await normalizeRawPhoto(image, analysis);
  } catch {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Capture JPEG cannot be decoded or normalized');
  }
}

export interface SessionPipelineDependencies {
  loadAssets?: (bucket: string) => Promise<ComposeAssets>;
  applyHats?: typeof applyHats;
  applyFrame?: typeof applyFrame;
}

/** The event id is part of the session contract, but frame art always comes from `FRAME_EVENT`. */
export function validateSessionPipelineInput(input: SessionPipelineInput): void {
  if (!input || !Array.isArray(input.shots) || input.shots.length !== 3
    || input.shots.some((shot, index) => shot?.index !== index + 1)
    || !validateEventId(input.eventId) || !isVerdict(input.verdict) || !input.bucket?.trim()) {
    throw new TerminalInputError('INVALID_ANALYSIS', 'Session requires three ordered captures, an event, and a verdict');
  }
}

export function createSessionPipeline(deps: SessionPipelineDependencies = {}) {
  return async (input: SessionPipelineInput): Promise<SessionPipelineResult> => {
    validateSessionPipelineInput(input);
    let assets: ComposeAssets;
    try {
      assets = await (deps.loadAssets ?? loadComposeAssets)(input.bucket);
    } catch (error) {
      if (isComposeError(error) && error.code === 'ASSET_MISSING') {
        throw new TerminalInputError('ASSET_MISSING', 'A required frame or hat is missing');
      }
      throw error; // Permission, network, and service failures remain retryable.
    }
    const images: Buffer[] = [];
    for (const shot of input.shots) {
      const normalized = await normalizeSessionShot(shot.image, shot.analysis);
      images.push(await (deps.applyHats ?? applyHats)(normalized.buffer, normalized.faces, assets.hat));
    }
    const canvas = await composeSessionPhotos(images as [Buffer, Buffer, Buffer], assets.slots);
    // Canvas already has the final dimensions: applyFrame overlays once without changing slot geometry.
    const framed = await (deps.applyFrame ?? applyFrame)(canvas, input.verdict, assets.frames, { photoFit: 'canvas' });
    const jpegBuffer = await sharp(framed).flatten({ background: '#0b2a1e' })
      .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
    return { jpegBuffer, ...SESSION_SIZE, verdict: input.verdict };
  };
}

export const processSessionPipeline = createSessionPipeline();
