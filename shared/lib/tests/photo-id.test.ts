import { describe, expect, it } from "vitest";
import {
  UUID_V4_RE,
  buildFinalPhotoKey,
  buildRawPhotoKey,
  buildRawShotKey,
  parseRawPhotoKey,
  parseRawShotKey,
  validateEventId,
  validatePhotoId,
} from "../index.js";

const VALID_IDS = [
  "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
  "00000000-0000-4000-9000-000000000000",
  "ffffffff-ffff-4fff-afff-ffffffffffff",
  "12345678-9abc-4def-b012-3456789abcde",
];

describe("photo-id", () => {
  describe("validatePhotoId", () => {
    it("accepts valid lowercase UUID v4 across all RFC 4122 variants", () => {
      for (const id of VALID_IDS) {
        expect(UUID_V4_RE.test(id)).toBe(true);
        expect(validatePhotoId(id)).toBe(id);
      }
    });

    it("rejects uppercase, wrong version, wrong variant, whitespace, and non-strings", () => {
      const invalidValues: unknown[] = [
        "A1B2C3D4-E5F6-4A1B-8C2D-3E4F5A6B7C8D",
        "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8D",
        "a1b2c3d4-e5f6-1a1b-8c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-3a1b-8c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-5a1b-8c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-7a1b-8c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-4a1b-0c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-4a1b-7c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-4a1b-cc2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-4a1b-fc2d-3e4f5a6b7c8d",
        "a1b2c3d4e5f64a1b8c2d3e4f5a6b7c8d",
        " a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d",
        "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d\n",
        "",
        null,
        undefined,
        12345,
        { photoId: VALID_IDS[0] },
      ];

      for (const value of invalidValues) {
        expect(validatePhotoId(value)).toBeNull();
      }
    });
  });

  describe("parseRawPhotoKey", () => {
    const id = VALID_IDS[0];

    it("parses a canonical raw S3 key", () => {
      expect(parseRawPhotoKey(`raw/${id}.jpg`)).toEqual({
        photoId: id,
        key: `raw/${id}.jpg`,
      });
    });

    it("decodes URL-encoded S3 keys", () => {
      expect(parseRawPhotoKey(`raw%2F${id}.jpg`)).toEqual({
        photoId: id,
        key: `raw/${id}.jpg`,
      });
      expect(parseRawPhotoKey(`raw%2f${id}%2ejpg`)).toEqual({
        photoId: id,
        key: `raw/${id}.jpg`,
      });
    });

    it("decodes plus signs as spaces and rejects keys with spaces", () => {
      expect(parseRawPhotoKey(`raw/+${id}.jpg`)).toBeNull();
      expect(parseRawPhotoKey(`raw/${id}+copy.jpg`)).toBeNull();
      expect(parseRawPhotoKey(`raw/my+photo.jpg`)).toBeNull();
    });

    it("rejects non-raw prefixes to prevent S3 infinite-loop triggers", () => {
      expect(parseRawPhotoKey(`final/${id}.jpg`)).toBeNull();
      expect(parseRawPhotoKey(`work/${id}.jpg`)).toBeNull();
      expect(parseRawPhotoKey(`assets/hats/santa.png`)).toBeNull();
      expect(parseRawPhotoKey(`assets/frames/default/nice.png`)).toBeNull();
      expect(parseRawPhotoKey(`final%2F${id}.jpg`)).toBeNull();
    });

    it("rejects path traversal, nested paths, uppercase UUIDs, wrong extensions, and malformed encoding", () => {
      const rejected = [
        "",
        `/raw/${id}.jpg`,
        `raw/../final/${id}.jpg`,
        `raw/%2e%2e/raw/${id}.jpg`,
        `raw/nested/${id}.jpg`,
        `raw/${id.toUpperCase()}.jpg`,
        `raw/${id}.JPG`,
        `raw/${id}.jpeg`,
        `raw/${id}.png`,
        `raw/${id}`,
        `raw/${id}.jpg/extra`,
        `raw/%ZZ${id}.jpg`,
        `raw%252F${id}.jpg`,
      ];

      for (const rawKey of rejected) {
        expect(parseRawPhotoKey(rawKey)).toBeNull();
      }
    });
  });

  describe("indexed shot keys and event segments", () => {
    it("round-trips precisely three indices, including S3 URI encoding", () => {
      for (const index of [1, 2, 3] as const) {
        const key = buildRawShotKey(VALID_IDS[0], index);
        expect(parseRawShotKey(encodeURIComponent(key))).toEqual({ photoId: VALID_IDS[0], index, key });
      }
    });

    it("rejects noncanonical indices, legacy keys, other prefixes and malformed encoding", () => {
      const id = VALID_IDS[0];
      for (const key of [
        `raw/${id}.jpg`, `raw/${id}/0.jpg`, `raw/${id}/4.jpg`, `raw/${id}/01.jpg`,
        `raw/${id}/1.jpeg`, `raw/${id}/1.JPG`, `raw/${id}/1.jpg/extra`,
        `raw/${id.toUpperCase()}/1.jpg`, `final/${id}/1.jpg`, `work/${id}/1.jpg`,
        `raw/${id}/../1.jpg`, `raw%252F${id}/1.jpg`, `raw/${id}/%ZZ.jpg`,
        `raw/${id}/+1.jpg`, `raw/${id}/1.jpg\n`,
      ]) expect(parseRawShotKey(key)).toBeNull();
      for (const index of [0, 4, 1.5, "1", NaN]) {
        expect(() => buildRawShotKey(id, index as never)).toThrow(RangeError);
      }
      expect(() => buildRawShotKey("bad", 1)).toThrow(RangeError);
    });

    it("accepts safe asset segments only", () => {
      for (const value of ["default", "Xmas_2026-1", "a".repeat(64)]) expect(validateEventId(value)).toBe(value);
      for (const value of [null, "", "../default", "default/nice", "a".repeat(65), "default\n", "-start"])
        expect(validateEventId(value)).toBeNull();
    });
  });

  describe("buildRawPhotoKey and buildFinalPhotoKey", () => {
    it("builds canonical keys for valid photo IDs", () => {
      const id = VALID_IDS[0];
      expect(buildRawPhotoKey(id)).toBe(`raw/${id}.jpg`);
      expect(buildFinalPhotoKey(id)).toBe(`final/${id}.jpg`);
    });

    it("throws RangeError for invalid photo IDs", () => {
      const badIds = ["", "not-a-uuid", VALID_IDS[0].toUpperCase(), `../${VALID_IDS[0]}`];
      for (const bad of badIds) {
        expect(() => buildRawPhotoKey(bad)).toThrow(RangeError);
        expect(() => buildFinalPhotoKey(bad)).toThrow(RangeError);
      }
    });
  });
});
