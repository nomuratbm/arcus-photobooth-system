export type Verdict = "nice" | "naughty";

export type VerdictFilter = "all" | Verdict;

export interface ProcessedPhoto {
  key: string;
  photoId: string;
  url: string;
  lastModified: string;
  verdict: Verdict | null;
}

export interface PrintPhotosResponse {
  photos: ProcessedPhoto[];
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

export function parseVerdict(raw: unknown): Verdict | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "nice" || normalized === "naughty") {
    return normalized;
  }
  return null;
}
