"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

const DEFAULT_TIMEOUT = 60_000; // 60 seconds

// Pages that shouldn't reset: start is already home, and /print is admin-only.
const EXEMPT_PATHS = ["/", "/print"];

export function IdleReset({ timeoutMs = DEFAULT_TIMEOUT }: { timeoutMs?: number }) {
    const router = useRouter();
    const pathname = usePathname();
    const routerRef = useRef(router);
    const pathnameRef = useRef(pathname);

    useEffect(() => {
        routerRef.current = router;
        pathnameRef.current = pathname;
    }, [router, pathname]);

    useEffect(() => {
        let timer: number | null = null;

        const schedule = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => {
                if (!EXEMPT_PATHS.includes(pathnameRef.current)) {
                    routerRef.current.push("/");
                }
            }, timeoutMs);
        };

        const events = ["pointerdown", "pointermove", "keydown", "touchstart"];
        events.forEach((event) => window.addEventListener(event, schedule, { passive: true }));
        schedule();

        return () => {
            if (timer !== null) window.clearTimeout(timer);
            events.forEach((event) => window.removeEventListener(event, schedule));
        };
    }, [timeoutMs]);

    return null;
}