export {
  HatOverlay,
  DEFAULT_HAT_SRC,
  type HatOverlayProps,
} from "./HatOverlay";
export {
  drawHatsOverlay,
  drawHatsOnImageSpace,
  drawSingleHat,
  type CanvasContext2DLike,
  type DrawHatsOptions,
  type HatImageLike,
} from "./draw-hats";
export {
  computeDisplayMapping,
  mapHatTransformToDisplay,
  prepareFaceForDisplay,
  type DisplayMapping,
  type ObjectFitMode,
  type OverlayViewport,
} from "./display-transform";
export {
  HAT_CONFIG,
  computeHatTransform,
  mirrorFace,
  scaleFace,
  type Face,
  type FaceBox,
  type HatAnchor,
  type HatConfig,
  type HatTransform,
  type Point,
  type Size,
} from "./hat-math/index";
