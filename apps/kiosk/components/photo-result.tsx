"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Verdict } from "../../../shared/contracts";
import { KIOSK_COPY } from "@/lib/kiosk-copy";

const RESULT_SECONDS = 30;

const exitClassName = "rounded-full bg-paper px-8 py-3 font-medium text-ink";

// Single shared definition (shared/lib/types.ts via shared/contracts.ts); re-exported
// so callers such as /preview/result import the contract type, not a local copy.
export type { Verdict };

// Presentation only. Guest-facing verdict copy lives in apps/kiosk/lib/kiosk-copy.ts.
const VERDICT_CARD_CLASS: Record<Verdict, string> = {
  nice: "bg-nice text-paper",
  naughty: "bg-naughty text-paper",
};

export function VerdictBanner({ verdict }: { verdict: Verdict }) {
  return (
    <div
      className={`sticky top-4 z-10 w-full max-w-md rounded-3xl px-6 py-4 text-center shadow-xl ${VERDICT_CARD_CLASS[verdict]}`}
    >
      <p className="font-display text-3xl sm:text-4xl">{KIOSK_COPY.verdicts[verdict].banner}</p>
      <p className="mt-1 text-sm opacity-90">{KIOSK_COPY.verdicts.disclaimer}</p>
    </div>
  );
}

export function PhotoResult({ url, verdict }: { url: string; verdict?: Verdict }) {
  const router = useRouter();
  const routerRef = useRef(router);
  const [seconds, setSeconds] = useState(RESULT_SECONDS);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  useEffect(() => {
    let remaining = RESULT_SECONDS;
    const timer = window.setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setSeconds(remaining);
        return;
      }
      window.clearInterval(timer);
      routerRef.current.push("/");
    }, 1000);

    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-6xl flex-col items-center gap-6 px-6 py-8">
      {verdict ? <VerdictBanner verdict={verdict} /> : null}
      <p
        aria-live="polite"
        className="sticky top-28 z-10 rounded-full bg-ink/85 px-6 py-3 text-center backdrop-blur"
      >
        <span className="font-display text-5xl tabular-nums">{seconds}</span>
        <span className="mt-1 block text-sm text-paper/70">seconds</span>
      </p>
      <div className="relative aspect-[600/1697] h-[170dvh] max-w-[92vw] overflow-hidden rounded-[2rem] border-[12px] border-paper bg-black">
        <Image
          src={url}
          alt="Finished photobooth photo in its frame"
          fill
          unoptimized
          sizes="min(92vw, 61dvh)"
          className="object-contain"
        />
      </div>
      <Link href="/" className={exitClassName}>
        Exit
      </Link>
    </div>
  );
}

export function BoothNotice({
  message,
  action,
  onAction,
}: {
  message: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/75 px-8 text-center">
      <p className="max-w-sm text-lg">{message}</p>
      <button
        type="button"
        onClick={onAction}
        className="rounded-full bg-paper px-5 py-2 font-medium text-ink"
      >
        {action}
      </button>
    </div>
  );
}