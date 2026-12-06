import { SHOT_COUNT } from "../../../lib/contracts";
import type { RawPhoto } from "./types";

/**
 * Raw camera shots for the print desk.
 *
 * Every session writes one file per capture at `raw/{photoId}/{index}.jpg`
 * before the Lambda composes the strip, so the originals outlive the verdict art
 * on the strip. Those originals are what the smile-ratio calibration and the
 * detector acceptance runs are measured against, which is why the desk can list
 * them, pick individual ones and save them.
 *
 * This module deliberately imports neither `server-only` nor the AWS SDK: the
 * naming, count and ordering rules below are the session contract, and they stay
 * testable under `node --test` (see apps/kiosk/tests).
 */

const RAW_KEY_RE = /^raw\/([^/]+)\/([1-9])\.jpg$/;

/** Session ids are UUIDs in production; the shape keeps the proxy url inert. */
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** One listed object under the `raw/` prefix. */
export type RawObject = {
  key: string;
  lastModifiedMs: number;
};

/**
 * Raw shots are private (CloudFront only serves `final/`), so they stream
 * through the kiosk's own admin-only proxy route.
 */
const rawProxyUrl = (sessionId: string, shot: number): string =>
  `/api/photo?id=${encodeURIComponent(sessionId)}&shot=${shot}`;

/**
 * Bundled fixture used by the development fallback, which has no credentials to
 * proxy through. Tied to the shot number so a key stays authoritative even here.
 */
export const devSampleRawUrl = (shot: number): string =>
  `/samples/raw-sample-${shot}.jpg`;

/**
 * `raw/{photoId}/{shot}.jpg` -> the session and 1-based capture index.
 * Anything else (other prefixes, other extensions, a shot outside 1..SHOT_COUNT,
 * a traversal or an over-wide id) is dropped rather than passed to the proxy.
 */
export function parseRawKey(
  key: string | undefined,
): { sessionId: string; shot: number } | null {
  if (!key || key.includes("..")) return null;
  const match = RAW_KEY_RE.exec(key);
  if (!match) return null;
  const sessionId = match[1];
  const shot = Number(match[2]);
  if (!SESSION_ID_RE.test(sessionId)) return null;
  if (shot < 1 || shot > SHOT_COUNT) return null;
  return { sessionId, shot };
}

/**
 * One card in the desk. `{photoId}-{shot}` is the card identity: unique inside
 * the grid, and because a session's photoId is the same value the final strip is
 * stored under, it maps straight back to the strip it came from.
 */
export function rawPhotoFromObject(object: RawObject): RawPhoto | null {
  const parsed = parseRawKey(object.key);
  if (!parsed) return null;
  const { sessionId, shot } = parsed;
  return {
    key: object.key,
    photoId: `${sessionId}-${shot}`,
    sessionId,
    shot,
    url: rawProxyUrl(sessionId, shot),
    lastModified: new Date(object.lastModifiedMs).toISOString(),
  };
}

/**
 * Re-checks raw entries that arrived over the wire. The S3 key is authoritative:
 * session, shot and the proxy URL are all rebuilt from it, so a payload can
 * never aim the desk at a host or a path the server did not list.
 */
export function coerceRawPhoto(value: unknown): RawPhoto | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.key !== "string" || typeof record.url !== "string") {
    return null;
  }
  const parsed = parseRawKey(record.key);
  if (!parsed) return null;
  const { sessionId, shot } = parsed;
  const proxied = rawProxyUrl(sessionId, shot);
  // The development fallback is the only non-proxied source, and it has to name
  // the same shot the key does; nothing else is accepted.
  if (record.url !== proxied && record.url !== devSampleRawUrl(shot)) return null;

  return {
    key: record.key,
    photoId: `${sessionId}-${shot}`,
    sessionId,
    shot,
    url: record.url,
    lastModified: typeof record.lastModified === "string" ? record.lastModified : "",
  };
}

/**
 * Newest session first (by its latest shot), then session id, then shots
 * ascending so a strip's raws always read 1, 2, 3. A key listed twice keeps the
 * more recent entry.
 */
export function collectRawPhotos(objects: Iterable<RawObject>): RawPhoto[] {
  const entries: { photo: RawPhoto; modifiedMs: number }[] = [];
  const indexOfKey = new Map<string, number>();

  for (const object of objects) {
    const photo = rawPhotoFromObject(object);
    if (!photo) continue;
    const at = indexOfKey.get(photo.key);
    if (at === undefined) {
      indexOfKey.set(photo.key, entries.length);
      entries.push({ photo, modifiedMs: object.lastModifiedMs });
    } else if (object.lastModifiedMs > entries[at].modifiedMs) {
      entries[at] = { photo, modifiedMs: object.lastModifiedMs };
    }
  }

  const sessionNewest = new Map<string, number>();
  for (const entry of entries) {
    sessionNewest.set(
      entry.photo.sessionId,
      Math.max(sessionNewest.get(entry.photo.sessionId) ?? 0, entry.modifiedMs),
    );
  }

  return entries
    .toSorted(
      (a, b) =>
        (sessionNewest.get(b.photo.sessionId) ?? 0) -
          (sessionNewest.get(a.photo.sessionId) ?? 0) ||
        a.photo.sessionId.localeCompare(b.photo.sessionId) ||
        a.photo.shot - b.photo.shot,
    )
    .map((entry) => entry.photo);
}

/**
 * Raws grouped by the session (== the strip's photoId) they belong to, each
 * group still in capture order. The desk uses this to hang a strip's shots
 * directly beneath that strip's card.
 */
export function groupRawPhotosBySession(
  photos: readonly RawPhoto[],
): Map<string, RawPhoto[]> {
  const grouped = new Map<string, RawPhoto[]>();
  for (const photo of photos) {
    const list = grouped.get(photo.sessionId);
    if (list) list.push(photo);
    else grouped.set(photo.sessionId, [photo]);
  }
  return grouped;
}
