import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { requestPresign, uploadJpeg, UploadConflictError } from "../lib/upload.ts";
import { parseWebSocketMessage } from "../lib/contracts.ts";

const here = dirname(fileURLToPath(import.meta.url));
const kioskRoot = resolve(here, "..");

function withFetch(mock, run) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  return Promise.resolve(run()).finally(() => {
    globalThis.fetch = original;
  });
}

const PRESIGN_URL = "https://api.example.com/dev/presign";
const ANALYSIS = {
  width: 1280,
  height: 720,
  smileRatio: 1.1,
  faces: [
    {
      box: { x: 10, y: 20, width: 100, height: 120 },
      confidence: 0.9,
      leftEye: { x: 40, y: 60 },
      rightEye: { x: 80, y: 60 },
      nose: { x: 60, y: 80 },
      mouthLeft: { x: 45, y: 100 },
      mouthRight: { x: 75, y: 100 },
    },
  ],
};

test("requestPresign posts the PresignRequest to the deployed endpoint", async () => {
  let seen = null;
  const fetchMock = async (url, init) => {
    seen = { url, init };
    return new Response(
      JSON.stringify({
        uploadUrl: "https://s3.example.com/put",
        key: "raw/abc/1.jpg",
        expiresIn: 180,
        headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const input = { photoId: "abc", index: 1, eventId: "default", analysis: ANALYSIS };
  const result = await withFetch(fetchMock, () => requestPresign(PRESIGN_URL, input));

  assert.equal(seen.url, PRESIGN_URL, "must POST to the configured presign URL, not a local route");
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(JSON.parse(seen.init.body), input, "body must be the full PresignRequest");
  assert.equal(result.uploadUrl, "https://s3.example.com/put");
  assert.equal(result.headers["If-None-Match"], "*");
});

test("requestPresign surfaces a rejected presign code and message", async () => {
  const fetchMock = async () =>
    new Response(JSON.stringify({ code: "ANALYSIS_CONFLICT", message: "capture changed" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });

  await withFetch(fetchMock, async () => {
    await assert.rejects(
      () => requestPresign(PRESIGN_URL, { photoId: "abc", index: 1, eventId: "default", analysis: ANALYSIS }),
      (error) => error.code === "ANALYSIS_CONFLICT" && error.status === 409,
    );
  });
});

test("uploadJpeg sends every returned header including the If-None-Match conditional", async () => {
  let seen = null;
  const fetchMock = async (url, init) => {
    seen = { url, init };
    return new Response(null, { status: 200 });
  };
  const headers = { "Content-Type": "image/jpeg", "If-None-Match": "*" };
  await withFetch(fetchMock, () => uploadJpeg("https://s3.example.com/put", new Blob(["x"]), headers));

  assert.equal(seen.init.method, "PUT");
  assert.equal(seen.init.headers["Content-Type"], "image/jpeg");
  assert.equal(seen.init.headers["If-None-Match"], "*");
});

test("uploadJpeg raises a typed conflict on HTTP 412", async () => {
  const fetchMock = async () => new Response(null, { status: 412 });
  await withFetch(fetchMock, async () => {
    await assert.rejects(
      () => uploadJpeg("https://s3.example.com/put", new Blob(["x"]), { "Content-Type": "image/jpeg", "If-None-Match": "*" }),
      UploadConflictError,
    );
  });
});

test("parseWebSocketMessage accepts v2 done/error and rejects an incomplete done", () => {
  const done = parseWebSocketMessage(
    JSON.stringify({ schemaVersion: 2, status: "done", key: "final/abc.jpg", verdict: "nice" }),
  );
  assert.equal(done?.status, "done");
  assert.equal(done?.key, "final/abc.jpg");
  assert.equal(done?.verdict, "nice");

  const error = parseWebSocketMessage(
    JSON.stringify({ schemaVersion: 2, status: "error", code: "NO_FACE", message: "no face" }),
  );
  assert.equal(error?.status, "error");
  assert.equal(error?.code, "NO_FACE");

  // A done message without the server verdict is not a valid v2 result.
  assert.equal(parseWebSocketMessage(JSON.stringify({ status: "done", key: "final/abc.jpg" })), null);
});

test("the local /api/presign signing bypass is gone", () => {
  assert.equal(
    existsSync(resolve(kioskRoot, "app/api/presign/route.ts")),
    false,
    "apps/kiosk/app/api/presign/route.ts must be removed",
  );
  const uploadSource = readFileSync(resolve(kioskRoot, "lib/upload.ts"), "utf8");
  assert.ok(!uploadSource.includes("/api/presign"), "upload.ts must not call the local route");
  const s3Source = readFileSync(resolve(kioskRoot, "lib/s3.ts"), "utf8");
  assert.ok(!s3Source.includes("presignRawUpload"), "s3.ts must drop the local signer");
});

test("the guest session analyzes and presigns each shot through the v2 path", () => {
  const source = readFileSync(resolve(kioskRoot, "lib/guest-session.ts"), "utf8");
  assert.match(source, /captureAnalyzedJpeg/, "session must analyze the exact capture");
  assert.match(source, /photoId:\s*sessionId/, "presign request must carry the session photoId");
  assert.match(source, /index:\s*shot/, "presign request must carry the shot index");
  assert.match(source, /eventId,/, "presign request must carry the event id");
  assert.match(source, /analysis,/, "presign request must carry the per-shot analysis");
  assert.match(source, /presign\.headers/, "upload must send the returned conditional headers");
});
