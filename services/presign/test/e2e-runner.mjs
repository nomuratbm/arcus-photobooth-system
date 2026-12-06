import { WebSocket } from "ws";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import jpeg from "jpeg-js";

const VALID_VERDICTS = new Set(["nice", "naughty"]);
const REF_WIDTH = 896;
const REF_HEIGHT = 1200;

export function buildFixtureAnalysis(width, height, overrides = {}) {
  const scaleX = (x) => (x * width) / REF_WIDTH;
  const scaleY = (y) => (y * height) / REF_HEIGHT;

  const base = {
    width,
    height,
    smileRatio: 1.06,
    faces: [
      {
        box: {
          x: scaleX(360),
          y: scaleY(262),
          width: scaleX(196),
          height: scaleY(250),
        },
        confidence: 0.99,
        leftEye: { x: scaleX(411), y: scaleY(374) },
        rightEye: { x: scaleX(493), y: scaleY(365) },
        nose: { x: scaleX(459), y: scaleY(416) },
        mouthLeft: { x: scaleX(420), y: scaleY(456) },
        mouthRight: { x: scaleX(507), y: scaleY(446) },
      },
    ],
  };

  return { ...base, ...overrides };
}

function buildWsConnectUrl(wsUrl, photoId) {
  return wsUrl + (wsUrl.includes("?") ? "&" : "?") + "photoId=" + photoId;
}

function validateTimeout(timeoutMs) {
  const timeoutNum = Number(timeoutMs);
  if (!Number.isInteger(timeoutNum) || timeoutNum <= 0) {
    throw new Error("timeoutMs must be a finite positive integer");
  }
  return timeoutNum;
}

export async function executeE2E({
  wsUrl,
  presignUrl,
  cfDomain,
  imagePath,
  imageBytes,
  analysis,
  timeoutMs = 60000,
  log = console.log,
  errLog = console.error,
} = {}) {
  if (!wsUrl || !presignUrl || !cfDomain || (!imagePath && !imageBytes)) {
    throw new Error("Missing required parameters for executeE2E");
  }

  const timeoutNum = validateTimeout(timeoutMs);

  const bytes = imageBytes || readFileSync(imagePath);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new Error("TEST_IMAGE_PATH does not appear to be a JPEG file");
  }

  let decodedInput;
  try {
    decodedInput = jpeg.decode(bytes);
  } catch (err) {
    throw new Error("TEST_IMAGE_PATH cannot be decoded as a valid JPEG: " + err.message);
  }
  if (!decodedInput || decodedInput.width <= 0 || decodedInput.height <= 0) {
    throw new Error("TEST_IMAGE_PATH does not have valid dimensions");
  }

  log(
    "Loaded test image: " +
      bytes.length +
      " bytes (" +
      decodedInput.width +
      "x" +
      decodedInput.height +
      ")"
  );

  const photoId = randomUUID();
  const payloadAnalysis =
    analysis ?? buildFixtureAnalysis(decodedInput.width, decodedInput.height);
  log("Generated photoId: " + photoId);

  const timings = { start: Date.now() };
  let ws;
  let timeoutTimer;
  let isCleaningUp = false;

  const abortController = new AbortController();
  const { signal } = abortController;

  try {
    const timeoutPromise = new Promise((_, rej) => {
      timeoutTimer = setTimeout(() => {
        const err = new Error("Overall timeout after " + timeoutNum + "ms");
        abortController.abort(err);
        rej(err);
      }, timeoutNum);
    });
    timeoutPromise.catch(() => {});

    let wsOpenResolve, wsOpenReject;
    const wsOpenPromise = new Promise((res, rej) => {
      wsOpenResolve = res;
      wsOpenReject = rej;
    });
    wsOpenPromise.catch(() => {});

    let wsResultResolve, wsResultReject;
    const wsResultPromise = new Promise((res, rej) => {
      wsResultResolve = res;
      wsResultReject = rej;
    });
    wsResultPromise.catch(() => {});

    signal.addEventListener("abort", () => {
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        try {
          ws.terminate();
        } catch {}
      }
    });

    ws = new WebSocket(buildWsConnectUrl(wsUrl, photoId));

    ws.on("open", () => {
      timings.connected = Date.now();
      log("WebSocket connected (" + (timings.connected - timings.start) + "ms)");
      wsOpenResolve();
    });

    ws.on("error", (err) => {
      if (isCleaningUp) return;
      const e = new Error("WebSocket error: " + err.message);
      wsOpenReject(e);
      wsResultReject(e);
    });

    ws.on("close", (code) => {
      if (isCleaningUp) return;
      const e = new Error("WebSocket closed unexpectedly: code " + code);
      wsOpenReject(e);
      wsResultReject(e);
    });

    ws.on("message", (data) => {
      if (isCleaningUp) return;
      const raw = data.toString();
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        errLog("Received non-JSON message, ignoring");
        return;
      }

      if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
        errLog("Received non-object JSON message, ignoring");
        return;
      }

      if (typeof msg.status !== "string") {
        errLog("Received message without string status, ignoring");
        return;
      }

      timings.resultReceived = Date.now();

      if (msg.status === "done") {
        if (typeof msg.key !== "string" || msg.key !== "final/" + photoId + ".jpg") {
          wsResultReject(new Error("Result key does not match photoId: " + String(msg.key)));
          return;
        }
        if (typeof msg.verdict !== "string" || !VALID_VERDICTS.has(msg.verdict)) {
          wsResultReject(
            new Error("Result missing valid verdict: " + String(msg.verdict))
          );
          return;
        }
        wsResultResolve({ status: "done", key: msg.key, verdict: msg.verdict });
      } else if (msg.status === "error") {
        const errCode = typeof msg.code === "string" && msg.code ? msg.code : "UNKNOWN";
        const errMsg = typeof msg.message === "string" ? msg.message : "unknown";
        wsResultReject(new Error("Processing error [" + errCode + "]: " + errMsg));
      } else {
        errLog("Received message with unhandled status: " + msg.status + ", ignoring");
      }
    });

    await Promise.race([wsOpenPromise, timeoutPromise]);

    const presignRes = await fetch(presignUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoId, analysis: payloadAnalysis }),
      signal,
    });

    if (!presignRes.ok) {
      const body = await presignRes.text();
      throw new Error("Presign failed: " + presignRes.status + " " + body);
    }

    const presignData = await presignRes.json();
    timings.presigned = Date.now();
    log("Presigned URL received (" + (timings.presigned - timings.connected) + "ms)");

    if (typeof presignData.uploadUrl !== "string" || presignData.uploadUrl.length === 0) {
      throw new Error("Presign response missing uploadUrl");
    }

    if (presignData.key !== "raw/" + photoId + ".jpg") {
      throw new Error("Unexpected presign key: " + String(presignData.key));
    }

    if (typeof presignData.verdict !== "string" || !VALID_VERDICTS.has(presignData.verdict)) {
      throw new Error("Presign response missing valid verdict: " + String(presignData.verdict));
    }

    const uploadHeaders = {};
    if (presignData.headers) {
      for (const [k, v] of Object.entries(presignData.headers)) {
        uploadHeaders[k] = v;
      }
    }

    const uploadRes = await fetch(presignData.uploadUrl, {
      method: "PUT",
      headers: uploadHeaders,
      body: bytes,
      signal,
    });

    if (!uploadRes.ok) {
      throw new Error("Upload failed: " + uploadRes.status);
    }

    timings.uploaded = Date.now();
    log("Image uploaded (" + (timings.uploaded - timings.presigned) + "ms)");

    const result = await Promise.race([wsResultPromise, timeoutPromise]);

    if (result.verdict !== presignData.verdict) {
      throw new Error(
        "Verdict mismatch: presign returned " +
          presignData.verdict +
          " but WS returned " +
          result.verdict
      );
    }

    timings.processingComplete = Date.now();
    const processingDuration = (timings.resultReceived || Date.now()) - timings.uploaded;
    log("Processing result received: " + result.status + " (verdict=" + result.verdict + ")");
    log("Processing duration (upload to result): " + processingDuration + "ms");

    const baseUrl =
      cfDomain.startsWith("http://") || cfDomain.startsWith("https://")
        ? cfDomain.replace(/\/+$/, "")
        : "https://" + cfDomain.replace(/\/+$/, "");
    const finalUrl = baseUrl + "/" + result.key;

    const imgRes = await fetch(finalUrl, { signal });

    if (imgRes.status !== 200) {
      throw new Error("Final image fetch failed: " + imgRes.status);
    }

    const contentType = imgRes.headers.get("content-type") || "";
    const [mediaType] = contentType.split(";").map((s) => s.trim().toLowerCase());
    if (mediaType !== "image/jpeg") {
      throw new Error("Unexpected content-type: " + contentType);
    }

    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    if (imgBuf.length === 0) {
      throw new Error("Final image is empty");
    }

    if (imgBuf.length < 4 || imgBuf[0] !== 0xff || imgBuf[1] !== 0xd8 || imgBuf[2] !== 0xff) {
      throw new Error("Final image does not have JPEG signature");
    }

    let decodedFinal;
    try {
      decodedFinal = jpeg.decode(imgBuf);
    } catch (err) {
      throw new Error("Final image cannot be decoded as a valid JPEG: " + err.message);
    }
    if (!decodedFinal || decodedFinal.width <= 0 || decodedFinal.height <= 0) {
      throw new Error("Final image does not have valid dimensions");
    }

    timings.end = Date.now();

    if (timings.end - timings.start >= timeoutNum || signal.aborted) {
      throw new Error("Overall timeout after " + timeoutNum + "ms");
    }

    log(
      "Final image verified: " +
        imgBuf.length +
        " bytes (" +
        decodedFinal.width +
        "x" +
        decodedFinal.height +
        "), valid JPEG"
    );
    log("");
    log("--- Timing Summary ---");
    log("Total wall time:     " + (timings.end - timings.start) + "ms");
    log("WS connect:          " + (timings.connected - timings.start) + "ms");
    log("Presign:             " + (timings.presigned - timings.connected) + "ms");
    log("Upload:              " + (timings.uploaded - timings.presigned) + "ms");
    log("Processing:          " + processingDuration + "ms");
    log("Image fetch+verify:  " + (timings.end - timings.processingComplete) + "ms");
    log("Verdict:             " + result.verdict);
    log("");
    log("E2E happy path PASSED");

    return { photoId, key: result.key, verdict: result.verdict, timings };
  } catch (err) {
    if (signal.aborted) {
      throw new Error("Overall timeout after " + timeoutNum + "ms");
    }
    throw err;
  } finally {
    isCleaningUp = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      try {
        ws.terminate();
      } catch {}
    }
  }
}

export async function executeNegativeCases({
  wsUrl,
  presignUrl,
  timeoutMs = 30000,
  log = console.log,
} = {}) {
  if (!wsUrl || !presignUrl) {
    throw new Error("Missing required parameters for executeNegativeCases");
  }

  const timeoutNum = validateTimeout(timeoutMs);
  const start = Date.now();
  const abortController = new AbortController();
  const { signal } = abortController;
  const openSockets = new Set();
  let timeoutTimer;

  const timeoutPromise = new Promise((_, rej) => {
    timeoutTimer = setTimeout(() => {
      const err = new Error("Overall timeout after " + timeoutNum + "ms");
      abortController.abort(err);
      rej(err);
    }, timeoutNum);
  });
  timeoutPromise.catch(() => {});

  signal.addEventListener("abort", () => {
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {}
    }
  });

  async function openSocket(photoId) {
    const sock = new WebSocket(buildWsConnectUrl(wsUrl, photoId));
    openSockets.add(sock);
    let settled = false;

    const openPromise = new Promise((res, rej) => {
      sock.on("open", () => {
        if (settled) return;
        settled = true;
        res(sock);
      });
      sock.on("error", (err) => {
        if (settled) return;
        settled = true;
        rej(new Error("WebSocket error: " + err.message));
      });
      sock.on("close", (code) => {
        if (settled) return;
        settled = true;
        rej(new Error("WebSocket closed before open: code " + code));
      });
    });
    openPromise.catch(() => {});

    return Promise.race([openPromise, timeoutPromise]);
  }

  function closeSocket(sock) {
    openSockets.delete(sock);
    if (sock && sock.readyState !== WebSocket.CLOSED) {
      try {
        sock.terminate();
      } catch {}
    }
  }

  async function postExpectError(label, payload, expectedStatus, expectedCode) {
    const res = await fetch(presignUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(label + ": expected JSON error body, got: " + text);
    }
    if (res.status !== expectedStatus) {
      throw new Error(
        label +
          ": expected HTTP " +
          expectedStatus +
          ", got " +
          res.status +
          " (" +
          text +
          ")"
      );
    }
    if (!body || body.code !== expectedCode) {
      throw new Error(
        label +
          ": expected error code " +
          expectedCode +
          ", got " +
          String(body && body.code)
      );
    }
    log("Negative case PASSED [" + label + "]: HTTP " + res.status + " " + body.code);
    return { name: label, status: res.status, code: body.code };
  }

  try {
    const results = [];

    const noFaceId = randomUUID();
    const noFaceWs = await openSocket(noFaceId);
    try {
      results.push(
        await postExpectError(
          "no_face",
          {
            photoId: noFaceId,
            analysis: buildFixtureAnalysis(REF_WIDTH, REF_HEIGHT, { faces: [] }),
          },
          400,
          "NO_FACE"
        )
      );
    } finally {
      closeSocket(noFaceWs);
    }

    const malformedId = randomUUID();
    const malformedWs = await openSocket(malformedId);
    try {
      const malformedAnalysis = buildFixtureAnalysis(REF_WIDTH, REF_HEIGHT, {
        smileRatio: 9.5,
      });
      malformedAnalysis.faces[0].leftEye = { x: REF_WIDTH + 500, y: -25 };
      results.push(
        await postExpectError(
          "malformed_analysis",
          { photoId: malformedId, analysis: malformedAnalysis },
          400,
          "INVALID_ANALYSIS"
        )
      );
    } finally {
      closeSocket(malformedWs);
    }

    const unconnectedId = randomUUID();
    results.push(
      await postExpectError(
        "unconnected_session",
        {
          photoId: unconnectedId,
          analysis: buildFixtureAnalysis(REF_WIDTH, REF_HEIGHT),
        },
        400,
        "INVALID_ANALYSIS"
      )
    );

    const durationMs = Date.now() - start;
    if (durationMs >= timeoutNum || signal.aborted) {
      throw new Error("Overall timeout after " + timeoutNum + "ms");
    }

    log("All negative E2E cases PASSED (" + results.length + " cases, " + durationMs + "ms)");
    return { passed: results.length, durationMs, results };
  } catch (err) {
    if (signal.aborted) {
      throw new Error("Overall timeout after " + timeoutNum + "ms");
    }
    throw err;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {}
    }
    openSockets.clear();
  }
}

async function run() {
  const wsUrl = process.env.WS_URL;
  const presignUrl = process.env.PRESIGN_URL;
  const cfDomain = process.env.CLOUDFRONT_DOMAIN;
  const imagePath = process.env.TEST_IMAGE_PATH;
  const rawTimeout = process.env.TEST_TIMEOUT_MS;
  const skipNegative = process.env.SKIP_NEGATIVE_E2E === "1";

  const missing = [];
  if (!wsUrl) missing.push("WS_URL");
  if (!presignUrl) missing.push("PRESIGN_URL");
  if (!cfDomain) missing.push("CLOUDFRONT_DOMAIN");
  if (!imagePath) missing.push("TEST_IMAGE_PATH");

  if (missing.length > 0) {
    console.error("Missing required environment variables: " + missing.join(", "));
    console.error("");
    console.error("Required configuration:");
    console.error("  WS_URL            - WebSocket API endpoint (wss://...)");
    console.error("  PRESIGN_URL       - Presign Lambda HTTP endpoint");
    console.error("  CLOUDFRONT_DOMAIN - CloudFront distribution domain");
    console.error("  TEST_IMAGE_PATH   - Path to a local JPEG file for upload");
    console.error("");
    console.error("Optional:");
    console.error("  TEST_TIMEOUT_MS   - Overall timeout (default: 60000)");
    console.error("  SKIP_NEGATIVE_E2E - Set to 1 to skip negative cases");
    process.exit(1);
  }

  const timeoutMs = rawTimeout ? Number(rawTimeout) : 60000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    console.error("TEST_TIMEOUT_MS must be a positive integer");
    process.exit(1);
  }

  try {
    const happy = await executeE2E({
      wsUrl,
      presignUrl,
      cfDomain,
      imagePath,
      timeoutMs,
    });

    let negative = null;
    if (!skipNegative) {
      negative = await executeNegativeCases({
        wsUrl,
        presignUrl,
        timeoutMs,
      });
    }

    console.log("");
    console.log("=== E2E Run Summary ===");
    console.log("Happy path:     PASSED (" + happy.key + ", verdict=" + happy.verdict + ")");
    console.log(
      "Negative cases: " +
        (negative ? "PASSED (" + negative.passed + " cases)" : "SKIPPED")
    );
  } catch (err) {
    console.error("E2E test FAILED: " + err.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  run();
}
