import { devSampleRawUrl } from "./raw-shots";
import type { ProcessedPhoto, RawPhoto } from "./types";

/**
 * Bundled fixtures for the development fallback.
 *
 * `listProcessedPhotos` reports a storage error whenever the bucket, region or
 * distribution is missing or unreachable, which is exactly the state of a fresh
 * checkout with no AWS credentials. The desk then renders nothing at all, so
 * neither the layout nor the raw-shot harvest can be exercised locally. These
 * samples stand in for a completed session: two finished strips, each with the
 * three original camera shots the session contract stores at
 * `raw/{photoId}/{1..3}.jpg`.
 *
 * Served from `public/samples/`, never in production, and never written anywhere.
 */

const SAMPLE_TIMESTAMP = "2026-12-01T00:00:00.000Z";

const SAMPLE_STRIP_IDS = ["sample-strip-1", "sample-strip-2"] as const;

/** Two strips of the bundled sample image, one per verdict. */
export const DEV_SAMPLE_PHOTOS: ProcessedPhoto[] = [
  {
    key: "final/sample-strip-1.jpg",
    photoId: "sample-strip-1",
    url: "/samples/strip-sample.jpg",
    lastModified: SAMPLE_TIMESTAMP,
    verdict: "nice",
  },
  {
    key: "final/sample-strip-2.jpg",
    photoId: "sample-strip-2",
    url: "/samples/strip-sample.jpg",
    lastModified: SAMPLE_TIMESTAMP,
    verdict: "naughty",
  },
];

function sampleRaw(sessionId: string, shot: number): RawPhoto {
  return {
    key: `raw/${sessionId}/${shot}.jpg`,
    photoId: `${sessionId}-${shot}`,
    sessionId,
    shot,
    // The proxy needs credentials and a UUID session id, so the fallback reads
    // the bundled bytes straight from `public/samples/` instead.
    url: devSampleRawUrl(shot),
    lastModified: SAMPLE_TIMESTAMP,
  };
}

/**
 * Shots 1-3 for each sample session. `raw-sample-{shot}.jpg` is a landscape
 * 4:3 frame with a widening mouth per shot, so ordering and selection are
 * visible rather than inferred.
 */
export const DEV_SAMPLE_RAW_PHOTOS: RawPhoto[] = SAMPLE_STRIP_IDS.flatMap(
  (sessionId) => [1, 2, 3].map((shot) => sampleRaw(sessionId, shot)),
);
