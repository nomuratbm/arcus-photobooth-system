import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..", "..");
const EVENT_ID = "sample-event-001";
const WIDTH = 1200;
const HEIGHT = 1600;

function readPngDimensions(buf: Buffer) {
  if (buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
    return null;
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  return { w, h, bitDepth, colorType };
}

describe("sample event assets", () => {
  const bgPath = join(
    REPO_ROOT,
    "assets",
    "backgrounds",
    EVENT_ID,
    "background.png",
  );
  const frPath = join(REPO_ROOT, "assets", "frames", EVENT_ID, "frame.png");

  it("background.png exists and is a valid PNG", () => {
    expect(existsSync(bgPath)).toBe(true);
    const info = readPngDimensions(readFileSync(bgPath));
    expect(info).not.toBeNull();
  });

  it("frame.png exists and is a valid PNG", () => {
    expect(existsSync(frPath)).toBe(true);
    const info = readPngDimensions(readFileSync(frPath));
    expect(info).not.toBeNull();
  });

  it("background has correct dimensions", () => {
    const info = readPngDimensions(readFileSync(bgPath));
    expect(info?.w).toBe(WIDTH);
    expect(info?.h).toBe(HEIGHT);
  });

  it("frame has correct dimensions matching background", () => {
    const info = readPngDimensions(readFileSync(frPath));
    expect(info?.w).toBe(WIDTH);
    expect(info?.h).toBe(HEIGHT);
  });

  it("frame uses RGBA color type (has alpha channel)", () => {
    const info = readPngDimensions(readFileSync(frPath));
    expect(info?.colorType).toBe(6);
  });

  it("frame opening has genuinely transparent pixels", () => {
    const buf = readFileSync(frPath);
    let p = 8;
    const idats: Buffer[] = [];
    while (p < buf.length) {
      const len = buf.readUInt32BE(p);
      const type = buf.toString("ascii", p + 4, p + 8);
      if (type === "IDAT") {
        idats.push(buf.subarray(p + 8, p + 8 + len));
      }
      p += 12 + len;
    }
    const decompressed = inflateSync(Buffer.concat(idats));
    const rowLen = 1 + WIDTH * 4;
    const centerAlpha = decompressed[800 * rowLen + 1 + 600 * 4 + 3];
    const borderAlpha = decompressed[20 * rowLen + 1 + 600 * 4 + 3];
    expect(centerAlpha).toBe(0);
    expect(borderAlpha).toBe(255);
  });

  it("background and frame have matching dimensions", () => {
    const bgInfo = readPngDimensions(readFileSync(bgPath));
    const frInfo = readPngDimensions(readFileSync(frPath));
    expect(bgInfo?.w).toBe(frInfo?.w);
    expect(bgInfo?.h).toBe(frInfo?.h);
  });

  it("asset files have safe filenames", () => {
    expect(EVENT_ID.includes("/")).toBe(false);
    expect(EVENT_ID.includes("\\")).toBe(false);
    expect(EVENT_ID.includes("..")).toBe(false);
    expect(EVENT_ID.length).toBeGreaterThan(0);
    expect(EVENT_ID.length).toBeLessThan(100);
  });
});
