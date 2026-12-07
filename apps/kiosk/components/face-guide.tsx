/**
 * Soft oval guide overlaid on the live camera view so the guest knows where
 * to put their face before capture. Decorative only — Isaac's detectFaces
 * is what actually unlocks the Take photo button.
 */
export function FaceGuide() {
    return (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-4">
            <svg
                viewBox="0 0 400 520"
                className="h-[70%] w-auto drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]"
                aria-hidden="true"
            >
                <ellipse
                    cx="200"
                    cy="260"
                    rx="150"
                    ry="200"
                    fill="none"
                    stroke="rgba(255,248,238,0.85)"
                    strokeWidth="3"
                    strokeDasharray="12 10"
                />
            </svg>
            <p className="rounded-full bg-ink/70 px-4 py-1.5 text-sm text-paper backdrop-blur">
                Place your face inside the oval
            </p>
        </div>
    );
}