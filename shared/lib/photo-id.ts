import type { ShotIndex } from "../contracts.js";

export const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const RAW_PHOTO_KEY_RE =
  /^raw\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.jpg$/;

export function validatePhotoId(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  return UUID_V4_RE.test(raw) ? raw : null;
}

export function parseRawPhotoKey(
  rawKey: string,
): { photoId: string; key: string } | null {
  if (typeof rawKey !== "string" || rawKey.length === 0) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawKey.replace(/\+/g, " "));
  } catch {
    return null;
  }

  const match = RAW_PHOTO_KEY_RE.exec(decoded);
  if (!match) {
    return null;
  }

  const photoId = match[1];
  return { photoId, key: `raw/${photoId}.jpg` };
}

export function buildRawPhotoKey(photoId: string): string {
  const valid = validatePhotoId(photoId);
  if (!valid) {
    throw new RangeError("Invalid photoId: expected lowercase UUID v4");
  }
  return `raw/${valid}.jpg`;
}

export function validateEventId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(raw)
    ? raw : null;
}

export function buildRawShotKey(photoId: string, index: ShotIndex): string {
  if (!validatePhotoId(photoId) || ![1, 2, 3].includes(index)) {
    throw new RangeError("Expected lowercase UUID v4 and shot index 1, 2, or 3");
  }
  return `raw/${photoId}/${index}.jpg`;
}

export function parseRawShotKey(
  rawKey: string,
): { photoId: string; index: ShotIndex; key: string } | null {
  if (typeof rawKey !== "string") return null;
  let key: string;
  try {
    key = decodeURIComponent(rawKey.replace(/\+/g, " "));
  } catch {
    return null;
  }
  const match = /^raw\/([^/]+)\/([123])\.jpg$/.exec(key);
  if (!match || !validatePhotoId(match[1])) return null;
  return { photoId: match[1], index: Number(match[2]) as ShotIndex, key };
}

export function buildFinalPhotoKey(photoId: string): string {
  const valid = validatePhotoId(photoId);
  if (!valid) {
    throw new RangeError("Invalid photoId: expected lowercase UUID v4");
  }
  return `final/${valid}.jpg`;
}
