"use client";

import { SMILE_THRESHOLD, verdictFor } from "@/lib/scoring";

/**
 * Horizontal meter showing where the live smile ratio sits between Naughty and
 * Nice. Playful on purpose — never phrased as judging the person.
 *
 * The marker and the colour come from the shared scoring contract, so the meter
 * crosses over to green at exactly the ratio that yields a `nice` verdict.
 * Raw ratios run past 1 for a wide smile, so the bar saturates at 100%.
 */
export function SmileMeter({ ratio }: { ratio: number }) {
  const clamped = Math.max(0, Math.min(1, ratio));
  const percent = Math.round(clamped * 100);
  const isNice = verdictFor(ratio) === "nice";

  return (
    <div className="pointer-events-none absolute left-1/2 top-20 z-10 w-72 -translate-x-1/2">
      <div className="mb-2 flex justify-between text-xs font-semibold tracking-[0.2em] uppercase">
        <span className="text-naughty">Naughty</span>
        <span className="text-nice">Nice</span>
      </div>
      <div className="relative h-3 overflow-hidden rounded-full bg-paper/20 shadow-inner backdrop-blur">
        <div
          className="absolute inset-y-0 left-0 rounded-full transition-all duration-150 ease-out"
          style={{
            width: `${percent}%`,
            background: isNice ? "var(--color-nice)" : "var(--color-naughty)",
          }}
        />
        {/* threshold marker */}
        <div
          className="absolute inset-y-0 w-0.5 bg-paper/60"
          style={{ left: `${SMILE_THRESHOLD * 100}%` }}
        />
      </div>
      <p className="mt-2 text-center text-xs text-paper/80">
        {isNice ? "That is a Nice-list smile!" : "Keep smiling to stay on the Nice list!"}
      </p>
    </div>
  );
}
