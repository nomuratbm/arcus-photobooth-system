import type { NextConfig } from "next";
import { resolve } from "node:path";

function imageHosts(): { protocol: "https"; hostname: string }[] {
  const patterns = [{ protocol: "https" as const, hostname: "*.cloudfront.net" }];
  const raw = process.env.NEXT_PUBLIC_CLOUDFRONT_DOMAIN?.trim();
  if (!raw) return patterns;

  try {
    const hostname = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname;
    if (hostname && !hostname.endsWith(".cloudfront.net")) {
      patterns.push({ protocol: "https", hostname });
    }
  } catch {
    return patterns;
  }

  return patterns;
}

const nextConfig: NextConfig = {
  turbopack: {
    root: resolve(__dirname, "../.."),
    resolveAlias: {
      "./computeSmileRatio.js": "../../shared/scoring/computeSmileRatio.ts",
    },
  },
  async headers() {
    return [
      {
        source: "/vision/:asset(opencv-5\\.1\\.0\\.js|face_detection_yunet_2023mar\\.onnx)",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
  serverExternalPackages: [
    "@aws-sdk/client-s3",
    "@aws-sdk/s3-request-presigner",
  ],
  images: {
    remotePatterns: imageHosts(),
  },
};

export default nextConfig;
