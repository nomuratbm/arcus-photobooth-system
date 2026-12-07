"use client";

import { useEffect, useState } from "react";

const SMILE_THRESHOLD = 0.5;

/**
 * Horizontal meter showing where the smile ratio sits between Naughty and Nice.
 * Playful on purpose — never phrased as judging the person.
 */
export function SmileMeter({ ratio }: { ratio: number }) {
    const clamped = Math.max(0, Math.min(1, ratio));
    const percent = Math.round(clamped * 100);
    const isNice = clamped >= SMILE_THRESHOLD;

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
                Keep smiling to stay on the Nice list!
            </p>
        </div>
    );
}

/**
 * Stub meter that oscillates for a visual demo until Isaac's detectFaces +
 * Lawrence's computeSmileRatio are wired up. Swap for real ratio when ready.
 */
export function SmileMeterStub() {
    const [ratio, setRatio] = useState(0.5);

    useEffect(() => {
        let frame = 0;
        const timer = window.setInterval(() => {
            frame += 1;
            // Gentle sine wave between 0.2 and 0.8.
            setRatio(0.5 + 0.3 * Math.sin(frame / 12));
        }, 100);
        return () => window.clearInterval(timer);
    }, []);

    return <SmileMeter ratio={ratio} />;
}
