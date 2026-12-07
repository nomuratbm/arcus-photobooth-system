import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const kioskRoot = resolve(here, "..");
const visionDir = resolve(kioskRoot, "public/vision");
const loaderSource = readFileSync(resolve(visionDir, "loader.js"), "utf8");
const gitattributes = readFileSync(resolve(kioskRoot, "../../.gitattributes"), "utf8");

// Parse the asset table out of loader.js so this guard follows the real
// expectation instead of restating it.
const declared = [...loaderSource.matchAll(/\{\s*name:\s*"([^"]+)",\s*bytes:\s*(\d+)\s*\}/g)].map(
  ([, name, bytes]) => ({ name, bytes: Number(bytes) }),
);

test("loader.js declares all three vision assets", () => {
  assert.deepEqual(
    declared.map(({ name }) => name).sort(),
    [
      "face_detection_yunet_2023mar.onnx",
      "facial_expression_recognition_mobilefacenet_2022july_int8.onnx",
      "opencv-5.1.0.js",
    ],
  );
});

test("vision assets on disk match the byte counts loader.js verifies", () => {
  for (const { name, bytes } of declared) {
    const actual = statSync(resolve(visionDir, name)).size;
    assert.equal(
      actual,
      bytes,
      `${name}: on-disk ${actual} bytes != loader expectation ${bytes}. ` +
        "An LF->CRLF checkout changes the byte length and breaks live face detection.",
    );
  }
});

test(".gitattributes pins the vision assets as binary so autocrlf cannot rewrite them", () => {
  for (const { name } of declared) {
    const rule = `apps/kiosk/public/vision/${name} binary`;
    assert.ok(gitattributes.includes(rule), `missing .gitattributes rule: ${rule}`);
  }
});
