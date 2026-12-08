import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const SESSION_COOKIE = "kiosk_admin";
export const SESSION_TTL_SECONDS = 60 * 60 * 8;

/**
 * Print-desk access control is enabled: /print requires the staff pattern
 * before the desk renders or serves photos.
 */
export const ADMIN_AUTH_ENABLED = true;

const TOKEN_RE = /^(\d+)\.([0-9a-f]{64})$/;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS_PER_CLIENT = 5;
const MAX_FAILED_ATTEMPTS_GLOBAL = 20;
const MAX_RATE_LIMIT_ENTRIES = 500;
const GLOBAL_BUCKET_KEY = "__global__";

type AttemptBucket = {
  attempts: number[];
};

const failedAttempts = new Map<string, AttemptBucket>();

// Row-major tiles: 1–3 top, 4–6 middle, 7–9 bottom. Keep the credential
// server-only; the client receives neither the pattern nor its expected hash.
// This shared convenience lock is known to anyone with source access.
const ADMIN_PATTERN = "321478965";

export function isValidAdminPattern(candidate: unknown): boolean {
  return (
    typeof candidate === "string" &&
    /^[1-9]{9}$/.test(candidate) &&
    passwordsMatch(candidate, ADMIN_PATTERN)
  );
}

function passwordsMatch(left: string, right: string): boolean {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

function signSessionExpiry(expiresAtSeconds: number): string {
  return createHmac("sha256", ADMIN_PATTERN)
    .update(`arcus-kiosk-admin:pattern:v3:${expiresAtSeconds}`)
    .digest("hex");
}

export function createAdminSessionToken(
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const expiresAt = nowSeconds + SESSION_TTL_SECONDS;
  const signature = signSessionExpiry(expiresAt);
  return `${expiresAt}.${signature}`;
}

export function verifyAdminSessionToken(
  token: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!token) return false;

  const match = TOKEN_RE.exec(token);
  if (!match) return false;

  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowSeconds) {
    return false;
  }

  // Reject tokens claiming an expiry farther ahead than the server TTL allows.
  if (expiresAt > nowSeconds + SESSION_TTL_SECONDS + 60) {
    return false;
  }

  const expectedSignature = signSessionExpiry(expiresAt);
  return passwordsMatch(match[2], expectedSignature);
}

export function adminCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export async function verifyAdminSession(): Promise<boolean> {
  if (!ADMIN_AUTH_ENABLED) return true;

  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  return verifyAdminSessionToken(token);
}

function pruneAttempts(bucket: AttemptBucket, nowMs: number): number[] {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  bucket.attempts = bucket.attempts.filter((ts) => ts > cutoff);
  return bucket.attempts;
}

function pruneMapIfNeeded(nowMs: number): void {
  if (failedAttempts.size < MAX_RATE_LIMIT_ENTRIES) return;
  for (const [key, bucket] of failedAttempts) {
    if (pruneAttempts(bucket, nowMs).length === 0) {
      failedAttempts.delete(key);
    }
  }
  if (failedAttempts.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = failedAttempts.keys().next().value;
    if (oldestKey !== undefined) {
      failedAttempts.delete(oldestKey);
    }
  }
}

function checkBucketLimit(
  key: string,
  maxAttempts: number,
  nowMs: number,
): { allowed: boolean; retryAfterSeconds: number } {
  const bucket = failedAttempts.get(key);
  if (!bucket) return { allowed: true, retryAfterSeconds: 0 };

  const recent = pruneAttempts(bucket, nowMs);
  if (recent.length === 0) {
    failedAttempts.delete(key);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (recent.length >= maxAttempts) {
    const retryAfterMs = Math.max(1000, recent[0] + RATE_LIMIT_WINDOW_MS - nowMs);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

function recordBucketFailure(key: string, nowMs: number): void {
  pruneMapIfNeeded(nowMs);
  const existing = failedAttempts.get(key);
  if (existing) {
    pruneAttempts(existing, nowMs).push(nowMs);
  } else {
    failedAttempts.set(key, { attempts: [nowMs] });
  }
}

export function checkLoginRateLimit(
  clientKey: string,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const perClient = checkBucketLimit(clientKey, MAX_FAILED_ATTEMPTS_PER_CLIENT, nowMs);
  if (!perClient.allowed) return perClient;

  return checkBucketLimit(GLOBAL_BUCKET_KEY, MAX_FAILED_ATTEMPTS_GLOBAL, nowMs);
}

export function recordFailedLoginAttempt(clientKey: string, nowMs = Date.now()): void {
  recordBucketFailure(clientKey, nowMs);
  recordBucketFailure(GLOBAL_BUCKET_KEY, nowMs);
}

export function clearLoginAttempts(clientKey: string): void {
  failedAttempts.delete(clientKey);
  failedAttempts.delete(GLOBAL_BUCKET_KEY);
}
