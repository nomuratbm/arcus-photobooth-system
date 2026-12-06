import { describe, it, expect } from "vitest";
import { buildDeliveryUrl } from "../src/delivery-url.js";

describe("delivery-url", () => {
  const validPhotoId = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
  const validKey = `final/${validPhotoId}.jpg`;
  const validDomain = "d123456abcdef8.cloudfront.net";

  it("builds correct URL for valid domain and key", () => {
    const url = buildDeliveryUrl(validDomain, validKey);
    expect(url).toBe(`https://${validDomain}/${validKey}`);
  });

  it("trims whitespace from domain and key", () => {
    const url = buildDeliveryUrl(`  ${validDomain}  `, `  ${validKey}  `);
    expect(url).toBe(`https://${validDomain}/${validKey}`);
  });

  it("rejects non-string domain", () => {
    expect(() =>
      buildDeliveryUrl(null as unknown as string, validKey),
    ).toThrow(TypeError);
    expect(() =>
      buildDeliveryUrl(123 as unknown as string, validKey),
    ).toThrow(TypeError);
  });

  it("rejects non-string key", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, null as unknown as string),
    ).toThrow(TypeError);
    expect(() =>
      buildDeliveryUrl(validDomain, undefined as unknown as string),
    ).toThrow(TypeError);
  });

  it("rejects domain with protocol prefix", () => {
    expect(() =>
      buildDeliveryUrl(`https://${validDomain}`, validKey),
    ).toThrow(/Invalid CloudFront domain/);
    expect(() =>
      buildDeliveryUrl(`http://${validDomain}`, validKey),
    ).toThrow(/Invalid CloudFront domain/);
  });

  it("rejects domain with path or trailing slash", () => {
    expect(() => buildDeliveryUrl(`${validDomain}/`, validKey)).toThrow(
      /Invalid CloudFront domain/,
    );
    expect(() => buildDeliveryUrl(`${validDomain}/final`, validKey)).toThrow(
      /Invalid CloudFront domain/,
    );
  });

  it("rejects key that does not start with final/", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, `raw/${validPhotoId}.jpg`),
    ).toThrow(/Key must start with final\//);
    expect(() =>
      buildDeliveryUrl(validDomain, `${validPhotoId}.jpg`),
    ).toThrow(/Key must start with final\//);
  });

  it("rejects duplicated final/ prefix", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, `final/final/${validPhotoId}.jpg`),
    ).toThrow(/Invalid key path/);
  });

  it("rejects key with path traversal", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, `final/../${validPhotoId}.jpg`),
    ).toThrow(/Invalid key path/);
  });

  it("rejects key with wrong extension", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, `final/${validPhotoId}.png`),
    ).toThrow(/Key must end with \.jpg extension/);
  });

  it("rejects key with invalid photoId", () => {
    expect(() =>
      buildDeliveryUrl(validDomain, "final/not-a-uuid.jpg"),
    ).toThrow(/Key contains invalid photoId/);
    expect(() =>
      buildDeliveryUrl(validDomain, `final/${validPhotoId.toUpperCase()}.jpg`),
    ).toThrow(/Key contains invalid photoId/);
  });
});
