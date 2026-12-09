"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { saveRawShots, saveStripAsJpeg } from "@/lib/download";
import { coerceRawPhoto, groupRawPhotosBySession } from "../_lib/raw-shots";
import {
  isSafeGalleryUrl,
  type PrintPhotosResponse,
  type ProcessedPhoto,
  type RawPhoto,
  type Verdict,
  type VerdictFilter,
} from "../_lib/types";

const AUTO_REFRESH_MS = 15_000;
const PRINT_IMAGE_TIMEOUT_MS = 10_000;

const FILTER_OPTIONS: { value: VerdictFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "nice", label: "Nice" },
  { value: "naughty", label: "Naughty" },
];

function formatPhotoTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatPhotoTimestampTitle(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

function verdictLabel(verdict: Verdict | null): string {
  if (verdict === "nice") return "Nice";
  if (verdict === "naughty") return "Naughty";
  return "No verdict";
}

function verdictBadgeClass(verdict: Verdict | null): string {
  if (verdict === "nice") return "print-badge-nice";
  if (verdict === "naughty") return "print-badge-naughty";
  return "print-badge-unknown";
}

function normalizePhotos(
  raw: ProcessedPhoto[],
  cloudfrontDomain: string,
): ProcessedPhoto[] {
  const seen = new Map<string, ProcessedPhoto>();
  for (const item of raw) {
    if (!item || typeof item.key !== "string" || typeof item.url !== "string") {
      continue;
    }
    if (!isSafeGalleryUrl(item.url, cloudfrontDomain || undefined)) {
      continue;
    }
    if (!seen.has(item.key)) {
      seen.set(item.key, item);
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const aMs = Date.parse(a.lastModified) || 0;
    const bMs = Date.parse(b.lastModified) || 0;
    return bMs - aMs || a.key.localeCompare(b.key);
  });
}

/**
 * Raw shots are rebuilt from their S3 key by `coerceRawPhoto`, which drops
 * anything whose key does not parse or whose url is not the proxy path the key
 * implies. Order stays newest session first, shots ascending.
 */
function normalizeRawPhotos(raw: unknown): RawPhoto[] {
  if (!Array.isArray(raw)) return [];
  const photos: RawPhoto[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const coerced = coerceRawPhoto(item);
    if (!coerced || seen.has(coerced.key)) continue;
    seen.add(coerced.key);
    photos.push(coerced);
  }
  return photos;
}

function preloadImageForPrint(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    let settled = false;

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Timed out waiting for image to load."));
    }, PRINT_IMAGE_TIMEOUT_MS);

    const finish = (ok: boolean, message?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (ok) resolve();
      else reject(new Error(message ?? "Image failed to load."));
    };

    img.onload = () => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        finish(false, "Image could not be decoded.");
        return;
      }
      if (typeof img.decode === "function") {
        img
          .decode()
          .then(() => finish(true))
          .catch(() => finish(true));
      } else {
        finish(true);
      }
    };

    img.onerror = () => finish(false, "Image failed to load.");
    img.src = url;
  });
}

export function PrintGallery({
  cloudfrontDomain,
}: {
  cloudfrontDomain: string;
}) {
  const [photos, setPhotos] = useState<ProcessedPhoto[]>([]);
  const [rawPhotos, setRawPhotos] = useState<RawPhoto[]>([]);
  /** Strips whose raw shots are expanded, keyed by session (= strip photoId). */
  const [revealedSessions, setRevealedSessions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [selectedRawIds, setSelectedRawIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [savingRaws, setSavingRaws] = useState(false);
  const [rawError, setRawError] = useState<string | null>(null);
  const [savingStripKey, setSavingStripKey] = useState<string | null>(null);
  const [stripError, setStripError] = useState<string | null>(null);
  const [filter, setFilter] = useState<VerdictFilter>("all");
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [brokenKeys, setBrokenKeys] = useState<ReadonlySet<string>>(() => new Set());

  const [preparingKey, setPreparingKey] = useState<string | null>(null);
  const [printJob, setPrintJob] = useState<{
    photo: ProcessedPhoto;
    nonce: number;
  } | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const printImageRef = useRef<HTMLImageElement | null>(null);
  const printTriggeredNonceRef = useRef<number | null>(null);
  const printNonceCounterRef = useRef(0);

  const loadPhotos = useCallback(
    async (showSpinner: "initial" | "refresh" | "silent") => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;

      const controller = new AbortController();
      abortRef.current = controller;

      if (showSpinner === "initial") {
        setLoading(true);
      } else if (showSpinner === "refresh") {
        setRefreshing(true);
      }

      try {
        const response = await fetch("/api/print/photos", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });

        if (response.status === 401) {
          window.location.reload();
          return;
        }

        const data = (await response.json().catch(() => null)) as
          | PrintPhotosResponse
          | { error?: string }
          | null;

        if (!response.ok) {
          const message =
            data && "error" in data && typeof data.error === "string"
              ? data.error
              : "Could not load processed photos.";
          throw new Error(message);
        }

        const nextList =
          data && "photos" in data && Array.isArray(data.photos)
            ? normalizePhotos(data.photos, cloudfrontDomain)
            : [];
        const nextRaws =
          data && "rawPhotos" in data
            ? normalizeRawPhotos(data.rawPhotos)
            : [];

        setPhotos(nextList);
        setRawPhotos(nextRaws);

        // A shot that vanished from the listing can no longer be saved or shown.
        const listedRawIds = new Set(nextRaws.map((raw) => raw.photoId));
        setSelectedRawIds((prev) => {
          if (prev.size === 0) return prev;
          const retained = new Set<string>();
          for (const id of prev) {
            if (listedRawIds.has(id)) retained.add(id);
          }
          return retained.size === prev.size ? prev : retained;
        });

        const sessionsWithRaws = new Set(nextRaws.map((raw) => raw.sessionId));
        setRevealedSessions((prev) => {
          if (prev.size === 0) return prev;
          const retained = new Set<string>();
          for (const session of prev) {
            if (sessionsWithRaws.has(session)) retained.add(session);
          }
          return retained.size === prev.size ? prev : retained;
        });

        setLastUpdated(
          data && "fetchedAt" in data && typeof data.fetchedAt === "string"
            ? data.fetchedAt
            : new Date().toISOString(),
        );
        setError(null);
        setHasLoaded(true);

        // Clear broken-image flags for keys no longer present.
        setBrokenKeys((prev) => {
          if (prev.size === 0) return prev;
          const active = new Set(nextList.map((item) => item.key));
          const retained = new Set<string>();
          for (const key of prev) {
            if (active.has(key)) retained.add(key);
          }
          return retained.size === prev.size ? prev : retained;
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : "Could not load processed photos.";
        setError(message);
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [cloudfrontDomain],
  );

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void loadPhotos("silent");
    }, 0);

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        void loadPhotos("refresh");
      }
    }, AUTO_REFRESH_MS);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void loadPhotos("refresh");
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      abortRef.current?.abort();
    };
  }, [loadPhotos]);

  useEffect(() => {
    const clearPrintState = () => {
      printTriggeredNonceRef.current = null;
      setPrintJob(null);
    };

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("print")
        : null;

    const handleMediaChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        clearPrintState();
      }
    };

    window.addEventListener("afterprint", clearPrintState);
    mediaQuery?.addEventListener("change", handleMediaChange);

    return () => {
      window.removeEventListener("afterprint", clearPrintState);
      mediaQuery?.removeEventListener("change", handleMediaChange);
    };
  }, []);

  useEffect(() => {
    if (!printJob || printTriggeredNonceRef.current === printJob.nonce) return;
    let cancelled = false;
    const currentNonce = printJob.nonce;

    const triggerPrint = () => {
      if (cancelled || printTriggeredNonceRef.current === currentNonce) return;
      const img = printImageRef.current;
      if (!img || !img.complete || img.naturalWidth === 0) return;

      printTriggeredNonceRef.current = currentNonce;
      window.requestAnimationFrame(() => {
        if (cancelled) return;
        window.print();
      });
    };

    const img = printImageRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      triggerPrint();
    } else if (img) {
      img.addEventListener("load", triggerPrint, { once: true });
      return () => {
        cancelled = true;
        img.removeEventListener("load", triggerPrint);
      };
    }

    return () => {
      cancelled = true;
    };
  }, [printJob]);

  const counts = useMemo(() => {
    let nice = 0;
    let naughty = 0;
    for (const photo of photos) {
      if (photo.verdict === "nice") nice += 1;
      else if (photo.verdict === "naughty") naughty += 1;
    }
    return { all: photos.length, nice, naughty };
  }, [photos]);

  const filteredPhotos = useMemo(() => {
    if (filter === "all") return photos;
    return photos.filter((photo) => photo.verdict === filter);
  }, [photos, filter]);

  const rawsBySession = useMemo(
    () => groupRawPhotosBySession(rawPhotos),
    [rawPhotos],
  );

  // Selection is keyed by shot id, so it survives a refresh and stays scoped to
  // shots that are still listed.
  const selectedRaws = useMemo(
    () => rawPhotos.filter((raw) => selectedRawIds.has(raw.photoId)),
    [rawPhotos, selectedRawIds],
  );

  const toggleRawReveal = useCallback((sessionId: string) => {
    setRawError(null);
    setRevealedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }, []);

  const toggleRawSelection = useCallback((photoId: string) => {
    setSelectedRawIds((prev) => {
      const next = new Set(prev);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  }, []);

  /** Selects or clears one strip's raw shots. */
  const toggleSessionRawSelection = useCallback(
    (sessionId: string) => {
      const sessionRaws = rawsBySession.get(sessionId) ?? [];
      if (sessionRaws.length === 0) return;
      setSelectedRawIds((prev) => {
        const next = new Set(prev);
        const allPicked = sessionRaws.every((raw) => next.has(raw.photoId));
        for (const raw of sessionRaws) {
          if (allPicked) next.delete(raw.photoId);
          else next.add(raw.photoId);
        }
        return next;
      });
    },
    [rawsBySession],
  );

  const handleSaveRawShots = useCallback(async () => {
    if (savingRaws || selectedRaws.length === 0) return;
    setSavingRaws(true);
    setRawError(null);
    try {
      const failures = await saveRawShots(selectedRaws);
      if (failures > 0) {
        setRawError(
          `${failures} of ${selectedRaws.length} raw shots could not be saved. Check that the storage stack is reachable, then try again.`,
        );
      }
    } finally {
      setSavingRaws(false);
    }
  }, [savingRaws, selectedRaws]);

  const handleSaveStrip = useCallback(async (photo: ProcessedPhoto) => {
    if (savingStripKey !== null) return;
    setSavingStripKey(photo.key);
    setStripError(null);
    try {
      await saveStripAsJpeg(photo);
    } catch {
      setStripError(
        `Strip ${photo.photoId} could not be saved. Check your connection, then try again.`,
      );
    } finally {
      setSavingStripKey(null);
    }
  }, [savingStripKey]);

  const handleImageError = useCallback((key: string) => {
    setBrokenKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const handleImageLoad = useCallback((key: string) => {
    setBrokenKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const handlePrintPhoto = useCallback(async (photo: ProcessedPhoto) => {
    if (preparingKey !== null) return;
    setPrintError(null);
    setPreparingKey(photo.key);

    try {
      await preloadImageForPrint(photo.url);
      printNonceCounterRef.current += 1;
      setPrintJob({ photo, nonce: printNonceCounterRef.current });
    } catch {
      handleImageError(photo.key);
      setPrintError(
        `Photo ${photo.photoId} could not be loaded for printing. Refresh and try again.`,
      );
    } finally {
      setPreparingKey(null);
    }
  }, [preparingKey, handleImageError]);

  const hasLoadedPhotos = photos.length > 0 || hasLoaded;

  return (
    <>
      <section className="no-print flex flex-col gap-5" aria-label="Processed photo gallery">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-paper/15 pb-4">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by verdict">
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.value;
              const count = counts[option.value];
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(option.value)}
                  className={
                    active
                      ? "rounded-full bg-amber px-4 py-1.5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                      : "rounded-full border border-paper/25 px-4 py-1.5 text-sm text-paper/85 hover:border-paper/50 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                  }
                >
                  {option.label} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-sm text-paper/75">
            {selectedRaws.length > 0 ? (
              <>
                <span aria-live="polite" className="text-amber">
                  {selectedRaws.length} raw selected
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedRawIds(new Set())}
                  disabled={savingRaws}
                  className="rounded-full border border-paper/30 px-4 py-1.5 text-sm text-paper hover:border-paper/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:opacity-40"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveRawShots()}
                  disabled={savingRaws}
                  className="rounded-full border border-amber px-4 py-1.5 text-sm font-medium text-amber hover:bg-amber/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:opacity-40"
                >
                  {savingRaws
                    ? "Saving\u2026"
                    : `Save raw (${selectedRaws.length})`}
                </button>
              </>
            ) : null}
            {lastUpdated ? (
              <span aria-live="polite">
                Updated {formatPhotoTime(lastUpdated)}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void loadPhotos("refresh")}
              disabled={refreshing || loading}
              className="rounded-full border border-paper/30 px-4 py-1.5 text-sm text-paper hover:border-paper/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:opacity-40"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>

        {rawError !== null ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-amber"
          >
            <span>{rawError}</span>
            <button
              type="button"
              onClick={() => setRawError(null)}
              className="underline underline-offset-4 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {stripError !== null ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-amber"
          >
            <span>{stripError}</span>
            <button
              type="button"
              onClick={() => setStripError(null)}
              className="underline underline-offset-4 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {printError !== null ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-amber"
          >
            <span>{printError}</span>
            <button
              type="button"
              onClick={() => setPrintError(null)}
              className="underline underline-offset-4 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {photos.length > 0 && rawPhotos.length === 0 ? (
          <p className="text-xs text-paper/55">
            No raw shots are listed for these strips. Harvesting them needs
            s3:ListBucket on the raw/ prefix and s3:GetObject on raw/*.
          </p>
        ) : null}

        {error !== null && hasLoadedPhotos ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-amber"
          >
            <span>{error} Showing previously loaded photos.</span>
            <button
              type="button"
              onClick={() => void loadPhotos("refresh")}
              className="rounded-full border border-amber/50 px-3 py-1 text-xs font-medium text-amber hover:bg-amber/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Retry
            </button>
          </div>
        ) : null}

        {loading && photos.length === 0 ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-paper/15 px-6 py-12 text-center text-sm text-paper/75"
          >
            Loading processed photos…
          </div>
        ) : error !== null && !hasLoadedPhotos ? (
          <div
            role="alert"
            className="flex flex-col items-center gap-4 rounded-xl border border-amber/35 bg-amber/10 px-6 py-10 text-center"
          >
            <p className="text-base text-paper">{error}</p>
            <button
              type="button"
              onClick={() => void loadPhotos("initial")}
              className="rounded-full bg-amber px-5 py-2 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Try again
            </button>
          </div>
        ) : photos.length === 0 ? (
          <div className="rounded-xl border border-paper/15 px-6 py-12 text-center">
            <p className="text-base text-paper">No processed photos yet.</p>
            <p className="mt-1 text-sm text-paper/65">
              New photos appear automatically as guests finish at the booth.
            </p>
          </div>
        ) : filteredPhotos.length === 0 ? (
          <div className="rounded-xl border border-paper/15 px-6 py-12 text-center">
            <p className="text-base text-paper">
              No {filter === "nice" ? "Nice" : "Naughty"} photos found.
            </p>
            <button
              type="button"
              onClick={() => setFilter("all")}
              className="mt-3 rounded-full border border-paper/30 px-4 py-1.5 text-sm text-paper hover:border-paper/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Show all photos
            </button>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredPhotos.map((photo) => {
              const isBroken = brokenKeys.has(photo.key);
              const isPreparing = preparingKey === photo.key;
              const isSavingStrip = savingStripKey === photo.key;
              const badgeText = verdictLabel(photo.verdict);
              // A strip's raw shots share its photoId as the session id.
              const sessionRaws = rawsBySession.get(photo.photoId) ?? [];
              const isRevealed = revealedSessions.has(photo.photoId);
              const allSessionRawsSelected =
                sessionRaws.length > 0 &&
                sessionRaws.every((raw) => selectedRawIds.has(raw.photoId));

              return (
                <li
                  key={photo.key}
                  className="flex flex-col overflow-hidden rounded-xl border border-paper/15 bg-black/25"
                >
                  <div className="relative aspect-[3/4] w-full bg-black/40">
                    {isBroken ? (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-4 text-center text-sm text-paper/65">
                        <span>Image unavailable</span>
                        <span className="text-xs text-paper/45">{photo.photoId}</span>
                      </div>
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={photo.url}
                        alt={`${badgeText} photo captured ${formatPhotoTime(photo.lastModified)}`}
                        loading="lazy"
                        onError={() => handleImageError(photo.key)}
                        onLoad={() => handleImageLoad(photo.key)}
                        className="h-full w-full object-contain"
                      />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-paper/10 px-3.5 py-3">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span
                        className={`inline-flex w-fit items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${verdictBadgeClass(photo.verdict)}`}
                      >
                        {badgeText}
                      </span>
                      <time
                        dateTime={photo.lastModified}
                        title={formatPhotoTimestampTitle(photo.lastModified)}
                        className="truncate text-xs text-paper/65"
                      >
                        {formatPhotoTime(photo.lastModified)}
                      </time>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveStrip(photo)}
                        disabled={savingStripKey !== null}
                        aria-label={`Save final strip ${photo.photoId} as JPG`}
                        aria-busy={isSavingStrip}
                        className="shrink-0 rounded-full border border-amber px-4 py-1.5 text-sm font-medium text-amber hover:bg-amber/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isSavingStrip ? "Saving…" : "Save JPG"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePrintPhoto(photo)}
                        disabled={isBroken || preparingKey !== null}
                        aria-label={`Print ${badgeText.toLowerCase()} photo ${photo.photoId}`}
                        className="shrink-0 rounded-full bg-amber px-4 py-1.5 text-sm font-semibold text-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isPreparing ? "Preparing…" : "Print"}
                      </button>
                    </div>
                  </div>

                  {sessionRaws.length > 0 ? (
                    <div className="border-t border-paper/10 px-3.5 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => toggleRawReveal(photo.photoId)}
                          aria-expanded={isRevealed}
                          className="rounded-full border border-paper/25 px-3 py-1 text-xs text-paper/85 hover:border-paper/50 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                        >
                          {isRevealed
                            ? "Hide raw shots"
                            : `Raw shots (${sessionRaws.length})`}
                        </button>
                        {isRevealed ? (
                          <button
                            type="button"
                            onClick={() => toggleSessionRawSelection(photo.photoId)}
                            className="text-xs underline underline-offset-4 text-paper/70 hover:text-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
                          >
                            {allSessionRawsSelected ? "Clear all" : "Select all"}
                          </button>
                        ) : null}
                      </div>

                      {isRevealed ? (
                        <ul className="mt-3 grid grid-cols-3 gap-2">
                          {sessionRaws.map((raw) => {
                            const isChecked = selectedRawIds.has(raw.photoId);
                            const isRawBroken = brokenKeys.has(raw.key);
                            return (
                              <li key={raw.photoId}>
                                <button
                                  type="button"
                                  onClick={() => toggleRawSelection(raw.photoId)}
                                  aria-pressed={isChecked}
                                  aria-label={`Raw shot ${raw.shot} of ${raw.sessionId}, ${
                                    isChecked ? "selected" : "not selected"
                                  }`}
                                  title={raw.key}
                                  className={`relative block w-full overflow-hidden rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber ${
                                    isChecked
                                      ? "border-amber ring-2 ring-amber/50"
                                      : "border-paper/20 hover:border-paper/50"
                                  }`}
                                >
                                  {isRawBroken ? (
                                    <span className="flex aspect-[4/3] w-full items-center justify-center bg-black/40 px-1 text-center text-[10px] text-paper/60">
                                      unavailable
                                    </span>
                                  ) : (
                                    /* eslint-disable-next-line @next/next/no-img-element */
                                    <img
                                      src={raw.url}
                                      alt={`Raw shot ${raw.shot} from session ${raw.sessionId}`}
                                      loading="lazy"
                                      onError={() => handleImageError(raw.key)}
                                      onLoad={() => handleImageLoad(raw.key)}
                                      className="aspect-[4/3] w-full object-cover"
                                    />
                                  )}
                                  <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-paper">
                                    Raw {raw.shot}
                                  </span>
                                  {isChecked ? (
                                    <span
                                      aria-hidden="true"
                                      className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-amber text-[11px] font-bold text-ink"
                                    >
                                      &#10003;
                                    </span>
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {printJob !== null ? (
        <div className="print-sheet" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={printImageRef}
            src={printJob.photo.url}
            alt=""
            className="print-sheet-image"
          />
        </div>
      ) : null}
    </>
  );
}
