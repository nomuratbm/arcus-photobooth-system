import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..", "..");

/**
 * The processor renders exactly one frame set: `assets/frames/default/{nice,naughty}.png`.
 * Sessions still carry an event id for validation and DynamoDB routing, but frame art is
 * not per-event, so these are the only frame bytes that ever need to exist in S3. This
 * file guards what ships, not a per-event fixture.
 */
const FRAME_EVENT = "default";
const VERDICTS = ["nice", "naughty"] as const;
const WIDTH = 1200;
const HEIGHT = 3600;
const BPP = 4;

function framePath(verdict: string) {
  return join(REPO_ROOT, "assets", "frames", FRAME_EVENT, `${verdict}.png`);
}

function readPngHeader(buf: Buffer) {
  if (buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
    return null;
  }
  return {
    w: buf.readUInt32BE(16),
    h: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

/** Concatenates the IDAT chunks so the pixel stream can be inflated. */
function readIdat(buf: Buffer) {
  const idats: Buffer[] = [];
  let p = 8;
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString("ascii", p + 4, p + 8);
    if (type === "IDAT") idats.push(buf.subarray(p + 8, p + 8 + len));
    if (type === "IEND") break;
    p += 12 + len;
  }
  return Buffer.concat(idats);
}

/**
 * Reconstructs RGBA pixels from the filtered IDAT stream.
 *
 * The per-scanline filters mean raw inflated bytes are not pixel values, so any assertion
 * about transparency has to undo them first (PNG spec, filter types 0-4).
 */
function decodeRgba(idat: Buffer, width: number, height: number) {
  const stride = width * BPP;
  const raw = inflateSync(idat);
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + 1);
    const filter = raw[offset];
    const line = raw.subarray(offset + 1, offset + 1 + stride);
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= BPP ? cur[x - BPP] : 0;
      const b = prev[x];
      const c = x >= BPP ? prev[x - BPP] : 0;
      let v = line[x];
      switch (filter) {
        case 0:
          break;
        case 1:
          v += a;
          break;
        case 2:
          v += b;
          break;
        case 3:
          v += (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new Error(`Unsupported PNG filter type ${filter}`);
      }
      cur[x] = v & 0xff;
    }
    prev = cur;
  }
  return out;
}

function loadFrame(verdict: (typeof VERDICTS)[number]) {
  const path = framePath(verdict);
  expect(existsSync(path), `${verdict}.png must ship with the repo`).toBe(true);
  const file = readFileSync(path);
  const header = readPngHeader(file);
  expect(header, `${verdict}.png must be a valid PNG`).not.toBeNull();
  const pixels = decodeRgba(readIdat(file), WIDTH, HEIGHT);
  return {
    file,
    header: header!,
    alpha: (x: number, y: number) => pixels[(y * WIDTH + x) * BPP + 3],
    transparentPixels: () => {
      let count = 0;
      for (let offset = 3; offset < pixels.length; offset += BPP) {
        if (pixels[offset] === 0) count++;
      }
      return count;
    },
  };
}

describe("default verdict frame assets", () => {
  // Decoded lazily: unfiltering a 1200x3600 RGBA frame is not free, and a missing file
  // should fail its own test rather than abort collection.
  const cache = new Map<string, ReturnType<typeof loadFrame>>();
  const frameFor = (verdict: (typeof VERDICTS)[number]) => {
    const cached = cache.get(verdict) ?? loadFrame(verdict);
    cache.set(verdict, cached);
    return cached;
  };

  it.each(VERDICTS)("%s.png is an 8-bit RGBA PNG on the 1200x3600 canvas", (verdict) => {
    const { header } = frameFor(verdict);
    expect(header.w).toBe(WIDTH);
    expect(header.h).toBe(HEIGHT);
    expect(header.bitDepth).toBe(8);
    expect(header.colorType).toBe(6);
  });

  it.each(VERDICTS)("%s.png leaves the three photo windows transparent", (verdict) => {
    const frame = frameFor(verdict);
    // Borders stay opaque so the frame covers the session background.
    for (const [x, y] of [[4, 4], [WIDTH - 5, 4], [4, HEIGHT - 5], [WIDTH - 5, HEIGHT - 5]] as const) {
      expect(frame.alpha(x, y)).toBe(255);
    }
    // Each window is roughly 900x650 and the artwork covers ~80% of its own bounding box,
    // so the openings must still account for well over a third of the canvas.
    expect(frame.transparentPixels()).toBeGreaterThan(WIDTH * HEIGHT * 0.3);
  });

  it("resolves the pair from the pinned default folder", () => {
    for (const verdict of VERDICTS) {
      const relative = framePath(verdict)
        .slice(REPO_ROOT.length + 1)
        .split(/[\\/]/)
        .join("/");
      expect(relative).toBe(`assets/frames/${FRAME_EVENT}/${verdict}.png`);
      expect(relative).not.toContain("..");
    }
    expect(frameFor("nice").file.equals(frameFor("naughty").file)).toBe(false);
  });
});
