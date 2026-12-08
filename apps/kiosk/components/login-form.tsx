"use client";

import Link from "next/link";
import { useActionState, useRef, useState, type PointerEvent } from "react";
import { loginAdmin } from "@/lib/actions";
import {
  PATTERN_TILES,
  appendPatternTiles,
  crossedTiles,
  tileCenter,
  type PatternPoint,
} from "@/lib/pattern-input";

export type LoginErrorKind = "invalid" | "rate_limit" | null;

function errorMessage(error: LoginErrorKind): string | null {
  if (error === "rate_limit") {
    return "Too many failed attempts. Wait 15 minutes before trying again.";
  }
  if (error === "invalid") {
    return "Incorrect pattern. Please try again.";
  }
  return null;
}

export function LoginForm({ error }: { error: LoginErrorKind }) {
  const [pattern, setPattern] = useState<number[]>([]);
  const [drawing, setDrawing] = useState(false);
  const patternRef = useRef<number[]>([]);
  const pointerRef = useRef<{ id: number; point: PatternPoint } | null>(null);

  function updatePattern(next: number[]) {
    patternRef.current = next;
    setPattern(next);
  }

  function clearPattern() {
    pointerRef.current = null;
    setDrawing(false);
    updatePattern([]);
  }

  const [, formAction, pending] = useActionState(async (_state: null, formData: FormData) => {
    // Clear even when another failed attempt redirects to the same URL.
    clearPattern();
    await loginAdmin(formData);
    return null;
  }, null);

  function pointFromEvent(event: PointerEvent<HTMLDivElement>): PatternPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * 300,
      y: ((event.clientY - rect.top) / rect.height) * 300,
    };
  }

  function startPattern(event: PointerEvent<HTMLDivElement>) {
    if (pending || pointerRef.current || !event.isPrimary || event.button !== 0) return;
    const point = pointFromEvent(event);
    const tiles = crossedTiles(point, point);
    if (tiles.length === 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerRef.current = { id: event.pointerId, point };
    setDrawing(true);
    updatePattern(tiles);
  }

  function extendPattern(event: PointerEvent<HTMLDivElement>) {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId || pending) return;
    const point = pointFromEvent(event);
    updatePattern(appendPatternTiles(patternRef.current, crossedTiles(pointer.point, point)));
    pointerRef.current = { id: pointer.id, point };
  }

  function finishPattern(event: PointerEvent<HTMLDivElement>) {
    if (pointerRef.current?.id !== event.pointerId) return;
    extendPattern(event);
    pointerRef.current = null;
    setDrawing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function cancelPattern(event: PointerEvent<HTMLDivElement>) {
    if (pointerRef.current?.id === event.pointerId) clearPattern();
  }

  const message = errorMessage(error);
  const path = pattern.map((tile) => {
    const { x, y } = tileCenter(tile);
    return `${x},${y}`;
  }).join(" ");

  return (
    <form action={formAction} aria-busy={pending} className="w-full max-w-sm space-y-5">
      <div>
        <p className="text-xs tracking-[0.2em] text-paper/70 uppercase">ARCUS</p>
        <h1 className="font-display text-4xl">Print Desk</h1>
        <p className="mt-1 text-sm text-paper/75">
          Draw the staff pattern to view and print processed photos.
        </p>
      </div>

      {message !== null ? (
        <p
          role="alert"
          className="rounded-lg border border-amber/40 bg-amber/10 px-3.5 py-2.5 text-sm text-amber"
        >
          {message}
        </p>
      ) : null}

      <input type="hidden" name="pattern" value={pattern.join("")} />
      <fieldset disabled={pending} className="space-y-3">
        <legend className="text-sm font-semibold">Staff pattern</legend>
        <p id="pattern-help" className="text-xs text-paper/70">
          Swipe across the tiles in one motion, then choose Unlock. With a keyboard,
          Tab to each tile and press Space or Enter to select it. Clear to start over.
        </p>
        <div
          role="group"
          aria-label="Nine-tile pattern, numbered left to right, top to bottom"
          aria-describedby="pattern-help"
          className="relative mx-auto aspect-square w-full max-w-72 touch-none select-none rounded-2xl bg-black/20"
          onPointerDown={startPattern}
          onPointerMove={extendPattern}
          onPointerUp={finishPattern}
          onPointerCancel={cancelPattern}
          onLostPointerCapture={cancelPattern}
          onKeyDown={(event) => {
            if (event.key === "Escape") clearPattern();
          }}
        >
          <svg
            viewBox="0 0 300 300"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full text-amber/70"
          >
            <polyline
              points={path}
              fill="none"
              stroke="currentColor"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {PATTERN_TILES.map((tile) => {
            const center = tileCenter(tile);
            const selected = pattern.includes(tile);
            return (
              <button
                key={tile}
                type="button"
                aria-label={`Tile ${tile}`}
                aria-pressed={selected}
                onClick={(event) => {
                  // Pointer input is handled by the captured swipe. Zero-detail
                  // clicks support keyboard and assistive-technology activation.
                  if (event.detail === 0 && !pointerRef.current && !pending) {
                    updatePattern(appendPatternTiles(patternRef.current, [tile]));
                  }
                }}
                style={{ left: `${center.x / 3}%`, top: `${center.y / 3}%` }}
                className={`absolute flex h-[24%] w-[24%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-xl border text-xl font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:opacity-50 ${
                  selected
                    ? "border-amber bg-amber text-ink"
                    : "border-paper/30 bg-ink text-paper"
                }`}
              >
                {tile}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between text-sm">
          <p role="status" aria-live="polite" className="text-paper/70">
            {pattern.length} of 9 tiles selected
          </p>
          <button
            type="button"
            onClick={clearPattern}
            disabled={pending || pattern.length === 0}
            className="rounded-lg px-3 py-2 text-paper underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-amber disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      </fieldset>
      <noscript>JavaScript must be enabled to draw the staff pattern.</noscript>

      <button
        type="submit"
        disabled={pending || drawing || pattern.length !== 9}
        className="w-full rounded-full bg-amber px-4 py-3 text-sm font-semibold text-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:cursor-not-allowed disabled:opacity-40"
      >
        {pending ? "Unlocking…" : "Unlock"}
      </button>

      <Link
        href="/"
        className="block text-center text-sm text-paper/75 underline-offset-4 hover:text-paper hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
      >
        Back to kiosk
      </Link>
    </form>
  );
}
