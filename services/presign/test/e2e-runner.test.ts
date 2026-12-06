import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import jpeg from "jpeg-js";
import {
  buildFixtureAnalysis,
  executeE2E,
  executeNegativeCases,
} from "./e2e-runner.mjs";
import { validateAnalysis } from "../src/validate-analysis.js";

const GENUINE_JPEG = jpeg.encode(
  { data: Buffer.from([128, 128, 128, 255]), width: 1, height: 1 },
  50,
).data;

describe("e2e-runner offline behavior", () => {
  let server: Server;
  let wss: WebSocketServer;
  let port: number;
  let lastClientWs: WebSocket | undefined;
  let testScenario = "normal";
  let activePhotoId: string | null = null;
  let activeVerdict: "nice" | "naughty" = "nice";
  let lastPresignBody: Record<string, unknown> | null = null;
  const connectedPhotoIds = new Set<string>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.method === "POST" && req.url === "/presign") {
        if (testScenario === "stalled_presign") {
          return;
        }

        let body = "";
        req.on("data", (c) => {
          body += c;
        });
        req.on("end", () => {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          lastPresignBody = parsed;

          if (testScenario === "negative_wrong_code") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ code: "INTERNAL", message: "Wrong code" }));
            return;
          }

          const photoId = parsed.photoId as string;
          const validated = validateAnalysis(parsed.analysis);
          if (!validated.ok) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                code: validated.code,
                message: validated.message,
              }),
            );
            return;
          }

          if (!connectedPhotoIds.has(photoId)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                code: "INVALID_ANALYSIS",
                message:
                  "Photo session does not exist, has expired, or is no longer accepting uploads",
              }),
            );
            return;
          }

          activePhotoId = photoId;
          activeVerdict = validated.verdict;

          const responsePayload: Record<string, unknown> = {
            uploadUrl: `http://127.0.0.1:${port}/upload`,
            key: `raw/${activePhotoId}.jpg`,
            verdict: activeVerdict,
            expiresIn: 180,
            headers: { "Content-Type": "image/jpeg" },
          };

          if (testScenario === "missing_presign_verdict") {
            delete responsePayload.verdict;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(responsePayload));
        });
      } else if (req.method === "PUT" && req.url === "/upload") {
        if (testScenario === "stalled_upload") {
          return;
        }
        if (testScenario === "failed_put") {
          res.writeHead(500);
          res.end("S3 Upload Failed");
          return;
        }

        res.writeHead(200);
        res.end();

        if (testScenario === "error_notification") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send(
                JSON.stringify({
                  status: "error",
                  code: "ASSET_MISSING",
                  message: "Frame asset not found",
                }),
              );
            }
          }, 10);
        } else if (testScenario === "mismatched_key") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send(
                JSON.stringify({
                  status: "done",
                  key: "final/00000000-0000-4000-8000-000000000000.jpg",
                  verdict: activeVerdict,
                }),
              );
            }
          }, 10);
        } else if (testScenario === "verdict_mismatch") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send(
                JSON.stringify({
                  status: "done",
                  key: `final/${activePhotoId}.jpg`,
                  verdict: activeVerdict === "nice" ? "naughty" : "nice",
                }),
              );
            }
          }, 10);
        } else if (testScenario === "missing_ws_verdict") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send(
                JSON.stringify({
                  status: "done",
                  key: `final/${activePhotoId}.jpg`,
                }),
              );
            }
          }, 10);
        } else if (testScenario === "malformed_json_null") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send("null");
              setTimeout(() => {
                if (lastClientWs && lastClientWs.readyState === 1) {
                  lastClientWs.send(
                    JSON.stringify({
                      status: "done",
                      key: `final/${activePhotoId}.jpg`,
                      verdict: activeVerdict,
                    }),
                  );
                }
              }, 10);
            }
          }, 10);
        } else if (testScenario === "malformed_shapes") {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send("[1, 2]");
              lastClientWs.send('"a-string"');
              lastClientWs.send("12345");
              lastClientWs.send("true");
              lastClientWs.send(JSON.stringify({ status: 999 }));
              lastClientWs.send(JSON.stringify({ status: "pending" }));
              setTimeout(() => {
                if (lastClientWs && lastClientWs.readyState === 1) {
                  lastClientWs.send(
                    JSON.stringify({
                      status: "done",
                      key: `final/${activePhotoId}.jpg`,
                      verdict: activeVerdict,
                    }),
                  );
                }
              }, 15);
            }
          }, 10);
        } else if (
          testScenario === "normal" ||
          testScenario === "cleanup_check" ||
          testScenario === "failed_image_fetch" ||
          testScenario === "failed_image_type" ||
          testScenario === "stalled_final_response" ||
          testScenario === "stalled_final_body" ||
          testScenario === "corrupted_final_image"
        ) {
          setTimeout(() => {
            if (lastClientWs && lastClientWs.readyState === 1) {
              lastClientWs.send(
                JSON.stringify({
                  status: "done",
                  key: `final/${activePhotoId}.jpg`,
                  verdict: activeVerdict,
                }),
              );
            }
          }, 10);
        }
      } else if (req.method === "GET" && req.url && req.url.startsWith("/final/")) {
        if (testScenario === "stalled_final_response") {
          return;
        }
        if (testScenario === "stalled_final_body") {
          res.writeHead(200, { "Content-Type": "image/jpeg" });
          res.write(GENUINE_JPEG.subarray(0, 50));
          return;
        }
        if (testScenario === "failed_image_fetch") {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        if (testScenario === "failed_image_type") {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<html>Not a jpeg</html>");
          return;
        }
        if (testScenario === "corrupted_final_image") {
          const corrupted = Buffer.from(GENUINE_JPEG);
          corrupted[0] = 0x00;
          res.writeHead(200, { "Content-Type": "image/jpeg" });
          res.end(corrupted);
          return;
        }
        res.writeHead(200, { "Content-Type": "image/jpeg" });
        res.end(GENUINE_JPEG);
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    wss = new WebSocketServer({ server });
    wss.on("connection", (ws, req) => {
      lastClientWs = ws;
      const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const photoId = parsedUrl.searchParams.get("photoId");
      if (photoId) {
        connectedPhotoIds.add(photoId);
      }
      if (testScenario === "early_close") {
        setTimeout(() => {
          ws.close();
        }, 10);
      } else if (testScenario === "fast_completion") {
        setTimeout(() => {
          if (activePhotoId && ws.readyState === 1) {
            ws.send(
              JSON.stringify({
                status: "done",
                key: `final/${activePhotoId}.jpg`,
                verdict: activeVerdict,
              }),
            );
          }
        }, 5);
      }
    });

    await new Promise<void>((res) => {
      server.listen(0, "127.0.0.1", () => {
        port = (server.address() as AddressInfo).port;
        res();
      });
    });
  });

  afterAll(async () => {
    wss.close();
    await new Promise<void>((res) => server.close(() => res()));
  });

  beforeEach(() => {
    testScenario = "normal";
    activePhotoId = null;
    activeVerdict = "nice";
    lastPresignBody = null;
    connectedPhotoIds.clear();
  });

  it("buildFixtureAnalysis produces valid scaled landmarks for arbitrary dimensions", () => {
    for (const [w, h] of [
      [896, 1200],
      [1, 1],
      [1200, 1600],
    ]) {
      const analysis = buildFixtureAnalysis(w, h);
      const checked = validateAnalysis(analysis);
      expect(checked.ok).toBe(true);
      if (checked.ok) {
        expect(checked.verdict).toBe("nice");
      }
    }

    const naughty = buildFixtureAnalysis(896, 1200, { smileRatio: 0.4 });
    const checkedNaughty = validateAnalysis(naughty);
    expect(checkedNaughty.ok && checkedNaughty.verdict).toBe("naughty");
  });

  it("success: full v2 e2e cycle completes with verdict and verifies genuine JPEG", async () => {
    const result = await executeE2E({
      wsUrl: `ws://127.0.0.1:${port}`,
      presignUrl: `http://127.0.0.1:${port}/presign`,
      cfDomain: `http://127.0.0.1:${port}`,
      imageBytes: GENUINE_JPEG,
      timeoutMs: 3000,
      log: () => {},
      errLog: () => {},
    });

    expect(result.key).toBe(`final/${result.photoId}.jpg`);
    expect(result.verdict).toBe("nice");
    expect(result.timings.end).toBeGreaterThanOrEqual(result.timings.start);
    expect(lastPresignBody?.photoId).toBe(result.photoId);
    expect(lastPresignBody?.analysis).toBeDefined();
  });

  it("rejects verdict mismatch between presign and WS done notification", async () => {
    testScenario = "verdict_mismatch";
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: GENUINE_JPEG,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/Verdict mismatch/);
  });

  it("rejects missing verdict in presign response or WS done notification", async () => {
    testScenario = "missing_presign_verdict";
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: GENUINE_JPEG,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/Presign response missing valid verdict/);

    testScenario = "missing_ws_verdict";
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: GENUINE_JPEG,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/Result missing valid verdict/);
  });

  it("executeNegativeCases verifies NO_FACE, INVALID_ANALYSIS, and unconnected session", async () => {
    const summary = await executeNegativeCases({
      wsUrl: `ws://127.0.0.1:${port}`,
      presignUrl: `http://127.0.0.1:${port}/presign`,
      timeoutMs: 3000,
      log: () => {},
    });

    expect(summary.passed).toBe(3);
    expect(summary.results).toEqual([
      { name: "no_face", status: 400, code: "NO_FACE" },
      { name: "malformed_analysis", status: 400, code: "INVALID_ANALYSIS" },
      { name: "unconnected_session", status: 400, code: "INVALID_ANALYSIS" },
    ]);
  });

  it("executeNegativeCases rejects when server returns unexpected error code", async () => {
    testScenario = "negative_wrong_code";
    await expect(
      executeNegativeCases({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        timeoutMs: 3000,
        log: () => {},
      }),
    ).rejects.toThrow(/expected error code NO_FACE, got INTERNAL/);
  });

  it("rejects invalid timeout configuration", async () => {
    for (const bad of [0, -100, 1.5, "fast", Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        executeE2E({
          wsUrl: `ws://127.0.0.1:${port}`,
          presignUrl: `http://127.0.0.1:${port}/presign`,
          cfDomain: `http://127.0.0.1:${port}`,
          imageBytes: GENUINE_JPEG,
          timeoutMs: bad,
          log: () => {},
          errLog: () => {},
        }),
      ).rejects.toThrow(/timeoutMs must be a finite positive integer/);
    }
  });

  it("enforces overall deadline on stalled presign, upload, final response, and final body", async () => {
    for (const scenario of [
      "stalled_presign",
      "stalled_upload",
      "stalled_final_response",
      "stalled_final_body",
    ]) {
      testScenario = scenario;
      const start = Date.now();
      await expect(
        executeE2E({
          wsUrl: `ws://127.0.0.1:${port}`,
          presignUrl: `http://127.0.0.1:${port}/presign`,
          cfDomain: `http://127.0.0.1:${port}`,
          imageBytes: GENUINE_JPEG,
          timeoutMs: 120,
          log: () => {},
          errLog: () => {},
        }),
      ).rejects.toThrow(/Overall timeout after 120ms/);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(90);
      expect(elapsed).toBeLessThan(600);
    }
  });

  it("ignores malformed WS messages and completes on valid done message", async () => {
    for (const scenario of ["malformed_json_null", "malformed_shapes"]) {
      testScenario = scenario;
      const result = await executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: GENUINE_JPEG,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      });
      expect(result.verdict).toBe("nice");
    }
  });

  it("includes code and message on WS error notification", async () => {
    testScenario = "error_notification";
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: GENUINE_JPEG,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/Processing error \[ASSET_MISSING\]: Frame asset not found/);
  });

  it("rejects mismatched key, early WS close, failed PUT, failed final fetch, and wrong content-type", async () => {
    const cases: Array<[string, RegExp]> = [
      ["mismatched_key", /Result key does not match photoId/],
      ["early_close", /WebSocket closed unexpectedly/],
      ["failed_put", /Upload failed: 500/],
      ["failed_image_fetch", /Final image fetch failed: 404/],
      ["failed_image_type", /Unexpected content-type/],
      ["corrupted_final_image", /Final image does not have JPEG signature/],
    ];

    for (const [scenario, pattern] of cases) {
      testScenario = scenario;
      await expect(
        executeE2E({
          wsUrl: `ws://127.0.0.1:${port}`,
          presignUrl: `http://127.0.0.1:${port}/presign`,
          cfDomain: `http://127.0.0.1:${port}`,
          imageBytes: GENUINE_JPEG,
          timeoutMs: 2000,
          log: () => {},
          errLog: () => {},
        }),
      ).rejects.toThrow(pattern);
    }
  });

  it("rejects truncated and corrupted input JPEG files", async () => {
    const truncated = GENUINE_JPEG.subarray(0, 30);
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: truncated,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/TEST_IMAGE_PATH cannot be decoded as a valid JPEG/);

    const corrupted = Buffer.from(GENUINE_JPEG);
    corrupted[0] = 0x00;
    await expect(
      executeE2E({
        wsUrl: `ws://127.0.0.1:${port}`,
        presignUrl: `http://127.0.0.1:${port}/presign`,
        cfDomain: `http://127.0.0.1:${port}`,
        imageBytes: corrupted,
        timeoutMs: 2000,
        log: () => {},
        errLog: () => {},
      }),
    ).rejects.toThrow(/TEST_IMAGE_PATH does not appear to be a JPEG file/);
  });

  it("closes WebSocket client on completion and handles fast completion", async () => {
    testScenario = "cleanup_check";
    await executeE2E({
      wsUrl: `ws://127.0.0.1:${port}`,
      presignUrl: `http://127.0.0.1:${port}/presign`,
      cfDomain: `http://127.0.0.1:${port}`,
      imageBytes: GENUINE_JPEG,
      timeoutMs: 2000,
      log: () => {},
      errLog: () => {},
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(lastClientWs?.readyState).toBe(3);

    testScenario = "fast_completion";
    const fast = await executeE2E({
      wsUrl: `ws://127.0.0.1:${port}`,
      presignUrl: `http://127.0.0.1:${port}/presign`,
      cfDomain: `http://127.0.0.1:${port}`,
      imageBytes: GENUINE_JPEG,
      timeoutMs: 2000,
      log: () => {},
      errLog: () => {},
    });
    expect(fast.verdict).toBe("nice");
  });
});
