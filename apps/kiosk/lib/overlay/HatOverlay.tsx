"use client";

import { useEffect, useRef, type RefObject } from "react";
import {
  HAT_CONFIG,
  computeHatTransform,
  type Face,
  type HatConfig,
  type HatTransform,
} from "./hat-math/index.js";
import {
  computeDisplayMapping,
  mapHatTransformToDisplay,
  prepareFaceForDisplay,
  type ObjectFitMode,
} from "./display-transform.js";
import { drawSingleHat } from "./draw-hats.js";

export const DEFAULT_HAT_SRC = "/hats/santa.png";

export interface HatOverlayProps {
  /** Faces detected on the latest video frame (in raw video pixel coordinates). */
  faces: readonly Face[];
  /** Reference to the underlying `<video>` element so intrinsic dimensions are read live. */
  videoRef?: RefObject<HTMLVideoElement | null>;
  /** Explicit intrinsic dimensions when overlaying a still image instead of `<video>`. */
  sourceSize?: { width: number; height: number };
  /** Set true when the video preview is mirrored with CSS (`-scale-x-100`). Defaults to true. */
  mirrored?: boolean;
  /** Matches the video's `object-fit` (`"cover"` default, or `"contain"`). */
  fit?: ObjectFitMode;
  /** URL to the transparent Santa hat PNG. Defaults to `"/hats/santa.png"`. */
  hatSrc?: string;
  /**
   * Optional visual smoothing factor in `[0, 1)` between detector updates
   * (`0` = no extra lerp; e.g. `0.35` gently interpolates between ~10 fps updates).
   */
  smoothing?: number;
  /** Optional override for tunable hat constants. */
  config?: Readonly<HatConfig>;
  /** Extra CSS classes on the `<canvas>` element (must NOT apply `-scale-x-100`). */
  className?: string;
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  return Math.atan2(Math.sin(toRad - fromRad), Math.cos(toRad - fromRad));
}

function lerpTransform(prev: HatTransform, next: HatTransform, alpha: number): HatTransform {
  const rotationRad = prev.rotationRad + shortestAngleDelta(prev.rotationRad, next.rotationRad) * alpha;
  return {
    cx: prev.cx + (next.cx - prev.cx) * alpha,
    cy: prev.cy + (next.cy - prev.cy) * alpha,
    width: prev.width + (next.width - prev.width) * alpha,
    rotationRad,
    rotationDeg: (rotationRad * 180) / Math.PI,
  };
}

/**
 * Live Santa hat canvas overlay for the kiosk camera view.
 *
 * Mount inside the same positioned (`relative`) wrapper as `<video>`:
 * ```tsx
 * <div className="relative ...">
 *   <video ref={videoRef} className="absolute inset-0 h-full w-full -scale-x-100 object-cover" />
 *   <HatOverlay videoRef={videoRef} faces={faces} mirrored />
 * </div>
 * ```
 * Do NOT apply `-scale-x-100` to `<HatOverlay />`: it mirrors the face landmarks
 * internally so the Santa hat's pom-pom sits on the same side as in the final photo.
 */
export function HatOverlay({
  faces,
  videoRef,
  sourceSize,
  mirrored = true,
  fit = "cover",
  hatSrc = DEFAULT_HAT_SRC,
  smoothing = 0,
  config = HAT_CONFIG,
  className,
}: HatOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hatImgRef = useRef<HTMLImageElement | null>(null);
  const smoothedRef = useRef<HatTransform[]>([]);

  // Keep latest props in refs so a single rAF loop reads fresh values without restarting.
  const latestRef = useRef({
    faces,
    videoRef,
    sourceSize,
    mirrored,
    fit,
    smoothing,
    config,
  });

  useEffect(() => {
    latestRef.current = {
      faces,
      videoRef,
      sourceSize,
      mirrored,
      fit,
      smoothing,
      config,
    };
  }, [faces, videoRef, sourceSize, mirrored, fit, smoothing, config]);

  // Preload the Santa hat asset once per `hatSrc`.
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (!cancelled) {
        hatImgRef.current = img;
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        hatImgRef.current = null;
      }
    };
    img.src = hatSrc;

    return () => {
      cancelled = true;
    };
  }, [hatSrc]);

  // Render loop + ResizeObserver for responsive container and retina DPR changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssWidth = canvas.clientWidth;
    let cssHeight = canvas.clientHeight;

    const updateSize = () => {
      cssWidth = canvas.clientWidth;
      cssHeight = canvas.clientHeight;
    };

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updateSize())
        : null;
    observer?.observe(canvas);
    window.addEventListener("resize", updateSize);

    let rafId = 0;

    const render = () => {
      const state = latestRef.current;
      const video = state.videoRef?.current;
      const videoWidth = state.sourceSize?.width ?? video?.videoWidth ?? 0;
      const videoHeight = state.sourceSize?.height ?? video?.videoHeight ?? 0;
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

      const mapping = computeDisplayMapping({
        videoWidth,
        videoHeight,
        cssWidth,
        cssHeight,
        dpr,
        mirrored: state.mirrored,
        fit: state.fit,
      });

      if (!mapping) {
        if (canvas.width > 0 && canvas.height > 0) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        rafId = window.requestAnimationFrame(render);
        return;
      }

      if (canvas.width !== mapping.backingWidth || canvas.height !== mapping.backingHeight) {
        canvas.width = mapping.backingWidth;
        canvas.height = mapping.backingHeight;
      }

      ctx.setTransform(mapping.dpr, 0, 0, mapping.dpr, 0, 0);
      ctx.clearRect(0, 0, mapping.cssWidth, mapping.cssHeight);

      const hatImg = hatImgRef.current;
      if (hatImg && hatImg.naturalWidth > 0 && hatImg.naturalHeight > 0) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";

        const targets: HatTransform[] = [];
        for (const rawFace of state.faces) {
          const displayFace = prepareFaceForDisplay(rawFace, mapping);
          const videoTransform = computeHatTransform(displayFace, state.config);
          if (!videoTransform) continue;
          targets.push(mapHatTransformToDisplay(videoTransform, mapping));
        }

        const clampedSmoothing = Math.max(0, Math.min(0.92, state.smoothing));
        let rendered = targets;

        if (clampedSmoothing > 0 && smoothedRef.current.length > 0 && targets.length > 0) {
          const alpha = 1 - clampedSmoothing;
          const prevList = smoothedRef.current;
          rendered = targets.map((target) => {
            let best: HatTransform | null = null;
            let bestDist = target.width * 1.5;
            for (const prev of prevList) {
              const dist = Math.hypot(target.cx - prev.cx, target.cy - prev.cy);
              if (dist < bestDist) {
                bestDist = dist;
                best = prev;
              }
            }
            return best ? lerpTransform(best, target, alpha) : target;
          });
        }

        smoothedRef.current = rendered;

        for (const transform of rendered) {
          drawSingleHat(ctx, transform, hatImg, state.config);
        }
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, []);

  const mergedClassName = [
    "pointer-events-none absolute inset-0 h-full w-full",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return <canvas ref={canvasRef} aria-hidden="true" className={mergedClassName} />;
}
