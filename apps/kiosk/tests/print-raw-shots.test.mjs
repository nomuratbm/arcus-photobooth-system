import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Extensionless / directory .ts imports for the real print-desk modules (see ts-resolve.mjs).
register("./ts-resolve.mjs", import.meta.url);

const {
  parseRawKey,
  rawPhotoFromObject,
  collectRawPhotos,
  coerceRawPhoto,
  groupRawPhotosBySession,
} = await import("../app/print/_lib/raw-shots.ts");
const { isSafeGalleryUrl, isSameOriginSampleUrl } = await import(
  "../app/print/_lib/types.ts"
);
const { DEV_SAMPLE_PHOTOS, DEV_SAMPLE_RAW_PHOTOS } = await import(
  "../app/print/_lib/dev-samples.ts"
);

const { saveRawShots, saveStripAsJpeg } = await import("../lib/download.ts");

const here = dirname(fileURLToPath(import.meta.url));
const SESSION = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OTHER = "0a0b0c0d-1e2f-4a3b-9c8d-7e6f5a4b3c2d";

test("parseRawKey accepts the session contract: raw/{photoId}/{1..3}.jpg", () => {
  for (const shot of [1, 2, 3]) {
    assert.deepEqual(parseRawKey(`raw/${SESSION}/${shot}.jpg`), {
      sessionId: SESSION,
      shot,
    });
  }
});

test("parseRawKey rejects anything that is not one of the three shots", () => {
  const rejected = [
    undefined,
    "",
    `raw/${SESSION}/0.jpg`,
    `raw/${SESSION}/4.jpg`, // beyond SHOT_COUNT
    `raw/${SESSION}/1.png`,
    `raw/${SESSION}/1.jpeg`,
    `raw/${SESSION}/1.jpg/`,
    `final/${SESSION}.jpg`,
    `raw/a/b/1.jpg`,
    `raw/../${SESSION}/1.jpg`,
    `raw//1.jpg`,
    `raw/${"x".repeat(65)}/1.jpg`,
    `raw/${SESSION}/1.jpg?x=1`,
  ];
  for (const key of rejected) {
    assert.equal(parseRawKey(key), null, `expected ${String(key)} to be rejected`);
  }
});

test("a raw card is named {photoId}-{shot} and proxied through /api/photo", () => {
  const photo = rawPhotoFromObject({
    key: `raw/${SESSION}/2.jpg`,
    lastModifiedMs: Date.parse("2026-12-06T10:00:00.000Z"),
  });

  assert.equal(photo.photoId, `${SESSION}-2`);
  assert.equal(photo.sessionId, SESSION);
  assert.equal(photo.shot, 2);
  // Raw shots are private: never a CloudFront host, always the kiosk's own route.
  assert.equal(
    photo.url,
    `/api/photo?id=${encodeURIComponent(SESSION)}&shot=2`,
  );
  assert.equal(photo.lastModified, "2026-12-06T10:00:00.000Z");
});

test("collectRawPhotos orders newest session first with shots ascending", () => {
  const older = Date.parse("2026-12-06T09:00:00.000Z");
  const newer = Date.parse("2026-12-06T11:00:00.000Z");

  const photos = collectRawPhotos([
    // Listed in arbitrary order, as S3 returns keys lexicographically.
    { key: `raw/${SESSION}/3.jpg`, lastModifiedMs: older },
    { key: `raw/${OTHER}/1.jpg`, lastModifiedMs: newer },
    { key: `raw/${SESSION}/1.jpg`, lastModifiedMs: older },
    { key: `raw/${SESSION}/2.jpg`, lastModifiedMs: older },
    { key: `raw/${OTHER}/2.jpg`, lastModifiedMs: newer },
    { key: `raw/${OTHER}/3.jpg`, lastModifiedMs: newer },
  ]);

  assert.deepEqual(
    photos.map((photo) => photo.photoId),
    [
      `${OTHER}-1`,
      `${OTHER}-2`,
      `${OTHER}-3`,
      `${SESSION}-1`,
      `${SESSION}-2`,
      `${SESSION}-3`,
    ],
  );
});

test("collectRawPhotos keeps the newest listing of a duplicated key", () => {
  const photos = collectRawPhotos([
    { key: `raw/${SESSION}/1.jpg`, lastModifiedMs: Date.parse("2026-12-06T09:00:00.000Z") },
    { key: `raw/${SESSION}/1.jpg`, lastModifiedMs: Date.parse("2026-12-06T13:00:00.000Z") },
  ]);

  assert.equal(photos.length, 1);
  assert.equal(photos[0].lastModified, "2026-12-06T13:00:00.000Z");
});

test("groupRawPhotosBySession puts each strip's shots under its photoId", () => {
  const photos = collectRawPhotos([
    { key: `raw/${SESSION}/2.jpg`, lastModifiedMs: 1 },
    { key: `raw/${OTHER}/1.jpg`, lastModifiedMs: 2 },
    { key: `raw/${SESSION}/1.jpg`, lastModifiedMs: 1 },
  ]);
  const grouped = groupRawPhotosBySession(photos);

  assert.deepEqual([...grouped.keys()], [OTHER, SESSION]);
  assert.deepEqual(
    grouped.get(SESSION).map((photo) => photo.shot),
    [1, 2],
  );
});

test("coerceRawPhoto rebuilds the card from the key and ignores payload claims", () => {
  const coerced = coerceRawPhoto({
    key: `raw/${SESSION}/3.jpg`,
    // Stale fields the server no longer trusts.
    photoId: "totally-different",
    shot: 99,
    sessionId: "totally-different",
    url: `/api/photo?id=${encodeURIComponent(SESSION)}&shot=3`,
    lastModified: "2026-12-06T12:00:00.000Z",
  });

  assert.equal(coerced.photoId, `${SESSION}-3`);
  assert.equal(coerced.sessionId, SESSION);
  assert.equal(coerced.shot, 3);
});

test("coerceRawPhoto refuses a url the key does not imply", () => {
  const accepted = [
    { key: `raw/${SESSION}/1.jpg`, url: `/api/photo?id=${SESSION}&shot=1` },
    // The development fallback serves bundled bytes instead of proxying.
    { key: `raw/sample-strip-1/2.jpg`, url: "/samples/raw-sample-2.jpg" },
    { key: `raw/sample-strip-1/1.jpg`, url: "/samples/raw-sample-1.jpg" },
  ];
  for (const entry of accepted) {
    assert.notEqual(coerceRawPhoto(entry), null, `expected ${entry.url} accepted`);
  }

  const refused = [
    { key: `raw/${SESSION}/1.jpg`, url: `/api/photo?id=${OTHER}&shot=1` },
    // A sample url naming a different shot than the key: the key wins.
    { key: `raw/${SESSION}/1.jpg`, url: "/samples/raw-sample-2.jpg" },
    { key: `raw/sample-strip-1/2.jpg`, url: "/samples/raw-sample-1.jpg" },
    { key: `raw/${SESSION}/1.jpg`, url: "//evil.example/x.jpg" },
    { key: `raw/${SESSION}/1.jpg`, url: "https://evil.example/final/x.jpg" },
    { key: `raw/${SESSION}/1.jpg`, url: "javascript:alert(1)" },
    { key: `final/${SESSION}.jpg`, url: `/api/photo?id=${SESSION}&shot=1` },
    null,
    "raw",
    { key: `raw/${SESSION}/1.jpg` },
  ];
  for (const entry of refused) {
    assert.equal(coerceRawPhoto(entry), null, `expected ${String(entry)} refused`);
  }
});

test("the gallery gate still requires CloudFront for remote strip urls", () => {
  const domain = "d111111abcdef8.cloudfront.net";

  assert.equal(isSafeGalleryUrl(`https://${domain}/final/${SESSION}.jpg`, domain), true);
  assert.equal(isSafeGalleryUrl(`https://evil.example/final/${SESSION}.jpg`, domain), false);
  assert.equal(isSafeGalleryUrl(`https://${domain}/raw/${SESSION}/1.jpg`, domain), false);
  assert.equal(isSafeGalleryUrl(`http://${domain}/final/${SESSION}.jpg`, domain), false);
});

test("the gallery gate admits only kiosk-owned static samples", () => {
  assert.equal(isSafeGalleryUrl("/samples/strip-sample.jpg"), true);
  assert.equal(isSafeGalleryUrl("/samples/raw-sample-1.jpg"), true);
  assert.equal(isSameOriginSampleUrl("/samples/raw-sample-1.jpg"), true);

  for (const url of [
    "//evil.example/samples/x.jpg",
    "/samples/../secrets.json",
    "/samples/sub/x.jpg",
    "/api/photo?id=x&shot=1",
    "/samples/x.exe",
  ]) {
    assert.equal(isSafeGalleryUrl(url), false, `expected ${url} rejected`);
    assert.equal(isSameOriginSampleUrl(url), false, `expected ${url} rejected`);
  }
});

test("development samples carry shots 1-3 for every sample strip", () => {
  const stripIds = DEV_SAMPLE_PHOTOS.map((photo) => photo.photoId);

  for (const sessionId of stripIds) {
    const raws = DEV_SAMPLE_RAW_PHOTOS.filter(
      (photo) => photo.sessionId === sessionId,
    );
    assert.equal(raws.length, 3, `expected 3 raw shots for ${sessionId}`);
    assert.deepEqual(
      raws.map((photo) => photo.shot),
      [1, 2, 3],
    );
    assert.deepEqual(raws.map((photo) => photo.photoId), [
      `${sessionId}-1`,
      `${sessionId}-2`,
      `${sessionId}-3`,
    ]);
  }
});

test("every development sample url is a real JPEG on disk", () => {
  const urls = [
    ...DEV_SAMPLE_PHOTOS.map((photo) => photo.url),
    ...DEV_SAMPLE_RAW_PHOTOS.map((photo) => photo.url),
  ];

  assert.ok(urls.length > 0);
  for (const url of urls) {
    assert.match(url, /^\/samples\/[A-Za-z0-9._-]+\.jpg$/);
    const bytes = readFileSync(resolve(here, "..", "public", url.slice(1)));
    // JPEG SOI marker: the exported file is a decodable image, not an HTML error page.
    assert.equal(bytes[0], 0xff, `${url} start marker`);
    assert.equal(bytes[1], 0xd8, `${url} start marker`);
    assert.equal(bytes[2], 0xff, `${url} start marker`);
    assert.ok(bytes.length > 1000, `${url} looks truncated`);
  }
});

function mockDownloadBrowser(t) {
  const blobs = [];
  const downloads = [];
  const removed = [];
  const cleanup = [];
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement(tag) {
        // A JPEG download must not create a canvas or re-encode the strip.
        assert.equal(tag, "a");
        return {
          href: "",
          download: "",
          click() {
            downloads.push({ href: this.href, filename: this.download });
          },
          remove() {
            removed.push(this);
          },
        };
      },
      body: { append() {} },
    },
  });
  t.after(() => {
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      delete globalThis.document;
    }
  });
  t.mock.method(URL, "createObjectURL", (blob) => {
    blobs.push(blob);
    return `blob:download-${blobs.length}`;
  });
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {});
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    cleanup.push({ callback, delay });
    return 0;
  });
  return { blobs, downloads, removed, cleanup, revoke };
}

const remoteStrip = {
  key: `final/${SESSION}.jpg`,
  photoId: SESSION,
  url: `https://d111111abcdef8.cloudfront.net/final/${SESSION}.jpg`,
  lastModified: "2026-12-06T12:00:00.000Z",
  verdict: "nice",
};

test("saving a final strip proxies CloudFront and preserves the original JPEG bytes", async (t) => {
  const browser = mockDownloadBrowser(t);
  const bytes = readFileSync(resolve(here, "../public/samples/strip-sample.jpg"));
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    new Response(bytes, { headers: { "Content-Type": "image/jpeg" } }),
  );

  await saveStripAsJpeg(remoteStrip);

  assert.deepEqual(fetchMock.mock.calls.map((call) => call.arguments[0]), [
    `/api/photo?id=${SESSION}`,
  ]);
  assert.deepEqual(browser.downloads, [
    { href: "blob:download-1", filename: `${SESSION}.jpg` },
  ]);
  assert.equal(browser.blobs[0].type, "image/jpeg");
  assert.deepEqual(Buffer.from(await browser.blobs[0].arrayBuffer()), bytes);
  assert.equal(browser.removed.length, 1);
  assert.equal(browser.cleanup.length, 1);
  assert.equal(browser.cleanup[0].delay, 60_000);
  assert.equal(browser.revoke.mock.callCount(), 0);
  browser.cleanup[0].callback();
  assert.deepEqual(browser.revoke.mock.calls[0].arguments, ["blob:download-1"]);
});

test("saving a development strip uses its same-origin fixture instead of the proxy", async (t) => {
  const browser = mockDownloadBrowser(t);
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    new Response(new Blob(["sample"], { type: "image/jpeg" })),
  );
  const sample = DEV_SAMPLE_PHOTOS[0];

  await saveStripAsJpeg(sample);

  assert.equal(fetchMock.mock.calls[0].arguments[0], sample.url);
  assert.equal(browser.downloads[0].filename, `${sample.photoId}.jpg`);
});

test("a failed strip response is not downloaded and a subsequent retry can succeed", async (t) => {
  const browser = mockDownloadBrowser(t);
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    attempts += 1;
    return attempts === 1
      ? new Response("Photo is not available.", { status: 502 })
      : new Response(new Blob(["strip"], { type: "image/jpeg" }));
  });

  await assert.rejects(saveStripAsJpeg(remoteStrip), /Could not fetch.*502/);
  assert.equal(browser.downloads.length, 0);
  assert.equal(browser.blobs.length, 0);

  await saveStripAsJpeg(remoteStrip);
  assert.equal(browser.downloads.length, 1);
});

test("a strip network failure reaches the caller without saving an error file", async (t) => {
  const browser = mockDownloadBrowser(t);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Network unavailable");
  });

  await assert.rejects(saveStripAsJpeg(remoteStrip), /Network unavailable/);
  assert.equal(browser.downloads.length, 0);
  assert.equal(browser.cleanup.length, 0);
});

test("raw-shot saving retains its shot-specific URL, filename, and bytes", async (t) => {
  const browser = mockDownloadBrowser(t);
  const bytes = readFileSync(resolve(here, "../public/samples/raw-sample-2.jpg"));
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    new Response(bytes, { headers: { "Content-Type": "image/jpeg" } }),
  );
  const raw = rawPhotoFromObject({ key: `raw/${SESSION}/2.jpg`, lastModifiedMs: 1 });

  assert.equal(await saveRawShots([raw]), 0);
  assert.equal(fetchMock.mock.calls[0].arguments[0], `/api/photo?id=${SESSION}&shot=2`);
  assert.equal(browser.downloads[0].filename, `${SESSION}-2.jpg`);
  assert.deepEqual(Buffer.from(await browser.blobs[0].arrayBuffer()), bytes);
});
