/**
 * Hat and frame compositing for the processing Lambda.
 *
 * Typical use in the handler:
 *   const assets = await loadComposeAssets(bucket);   // ASSET_MISSING if absent
 *   const withHats = await applyHats(orientedPhoto, faces, assets.hat);
 *   const framed = await applyFrame(withHats, verdict, assets.frames);
 *   const jpeg = await sharp(framed).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
 */
export { applyHats, type ApplyHatsOptions } from './apply-hats.js';
export {
  applyFrame,
  FRAME_WINDOW,
  OUTPUT_SIZE,
  type ApplyFrameOptions,
  type PhotoFit,
  type Rect,
  type Verdict,
  type VerdictFrames,
} from './apply-frame.js';
export {
  loadComposeAssets,
  loadHatAsset,
  loadFrameAsset,
  clearComposeAssetCache,
  getComposeAssetCacheSize,
  frameKey,
  FRAME_EVENT,
  HAT_KEY,
  type ComposeAssets,
  type GetObjectFn,
} from './assets.js';
export { ComposeError, isComposeError, type ComposeErrorCode } from './errors.js';
export {
  detectPhotoWindows,
  photoSlotsForFrame,
  scaleRects,
  tileIntoThirds,
  unionSlots,
  SLOT_COUNT,
  type Size,
} from './slots.js';
