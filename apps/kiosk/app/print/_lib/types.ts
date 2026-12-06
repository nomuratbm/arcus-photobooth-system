export type Verdict = "nice" | "naughty";

export type VerdictFilter = "all" | Verdict;

export interface ProcessedPhoto {
  key: string;
  photoId: string;
  url: string;
  lastModified: string;
  verdict: Verdict | null;
}

/**
 * One original camera shot, listed beside the strip it was captured for. These
 * are never printed; the desk only ever reveals and saves them.
 */
export interface RawPhoto {
  /** `raw/{photoId}/{shot}.jpg` */
  key: string;
  /** `{photoId}-{shot}`, unique per card. */
  photoId: string;
  /** Equals the owning final strip's photoId. */
  sessionId: string;
  /** 1-based capture index, 1..SHOT_COUNT. */
  shot: number;
  /** Same-origin proxy path; raw shots are not served by CloudFront. */
  url: string;
  lastModified: string;
}

export interface PrintPhotosResponse {
  photos: ProcessedPhoto[];
  /** Empty when the bucket has no readable `raw/` prefix. */
  rawPhotos: RawPhoto[];
  fetchedAt: string;
}

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const FINAL_KEY_RE = /^final\/([A-Za-z0-9_-]{1,128})\.jpe?g$/i;

export function normalizeCloudFrontDomain(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#")) {
    return null;
  }

  let candidate = trimmed;
  if (/^https:\/\//i.test(candidate)) {
    candidate = candidate.slice("https://".length);
  } else if (candidate.includes("://")) {
    return null;
  }

  candidate = candidate.replace(/\/+$/, "");
  if (!candidate || candidate.includes("/") || !HOSTNAME_RE.test(candidate)) {
    return null;
  }

  return candidate.toLowerCase();
}

export function parseFinalPhotoKey(key: string | undefined): { key: string; photoId: string } | null {
  if (!key || key.endsWith("/") || key.includes("..")) return null;
  const match = FINAL_KEY_RE.exec(key);
  if (!match) return null;
  return { key, photoId: match[1] };
}

export function buildFinalPhotoUrl(domain: string, key: string): string | null {
  const host = normalizeCloudFrontDomain(domain);
  const parsed = parseFinalPhotoKey(key);
  if (!host || !parsed) return null;
  return `https://${host}/${parsed.key}`;
}

export function isSafePhotoUrl(url: string, configuredDomain?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;

  const keyFromPath = parsed.pathname.replace(/^\/+/, "");
  if (!parseFinalPhotoKey(keyFromPath)) return false;

  if (configuredDomain) {
    const normalizedHost = normalizeCloudFrontDomain(configuredDomain);
    if (!normalizedHost || parsed.hostname.toLowerCase() !== normalizedHost) {
      return false;
    }
  } else if (!HOSTNAME_RE.test(parsed.hostname)) {
    return false;
  }

  return true;
}

/** Bundled development fixtures live under `/samples/` and are same-origin. */
const DEV_SAMPLE_PATH_RE = /^\/samples\/[A-Za-z0-9._-]+\.jpe?g$/i;

/**
 * True only for a kiosk-owned static sample. The leading `/` must be followed by
 * `samples/`, so a host-relative `//host/x.jpg` never matches.
 */
export function isSameOriginSampleUrl(url: string): boolean {
  return DEV_SAMPLE_PATH_RE.test(url);
}

/**
 * Gallery URL gate: the CloudFront checks for a finished strip, plus the
 * kiosk's own read-only `/samples/` folder used by the development fallback.
 * A leading `//` is rejected because it would be host-relative.
 */
export function isSafeGalleryUrl(url: string, configuredDomain?: string): boolean {
  if (url.startsWith("/")) return isSameOriginSampleUrl(url);
  return isSafePhotoUrl(url, configuredDomain);
}

export function parseVerdict(raw: unknown): Verdict | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "nice" || normalized === "naughty") {
    return normalized;
  }
  return null;
}
