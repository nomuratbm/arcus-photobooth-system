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

export function buildFinalPhotoKey(photoId: string): string {
  const valid = validatePhotoId(photoId);
  if (!valid) {
    throw new RangeError("Invalid photoId: expected lowercase UUID v4");
  }
  return `final/${valid}.jpg`;
}
