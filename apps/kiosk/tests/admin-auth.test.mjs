import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { registerHooks } from "node:module";

// Exercise the real auth, actions, and protected listing without a Next request
// context or AWS. Only framework/storage boundaries are replaced.
const asModule = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const headersModule = asModule(`
  export const jar = new Map();
  export const requestHeaders = new Headers();
  export const writes = [];
  export async function cookies() {
    return {
      get: (name) => jar.has(name) ? { value: jar.get(name) } : undefined,
      set: (name, value, options) => { jar.set(name, value); writes.push({ name, value, options }); },
      delete: (name) => jar.delete(name),
    };
  }
  export async function headers() { return requestHeaders; }
`);
const photosModule = asModule(`
  export let calls = 0;
  export async function listProcessedPhotos() { calls++; return []; }
  export async function listRawPhotos() { calls++; return []; }
  export class PrintPhotosError extends Error {}
`);
registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubs = {
      "server-only": asModule("export {};"),
      "next/headers": headersModule,
      "next/navigation": asModule(`
        export function redirect(location) {
          throw Object.assign(new Error("Redirect"), { location });
        }
      `),
      "@/lib/auth": new URL("../lib/auth.ts", import.meta.url).href,
      "@/app/print/_lib/photos": photosModule,
      "@/app/print/_lib/dev-samples": asModule("export const DEV_SAMPLE_PHOTOS = [], DEV_SAMPLE_RAW_PHOTOS = [];"),
    };
    if (stubs[specifier]) return { url: stubs[specifier], shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const auth = await import("../lib/auth.ts");
const { loginAdmin, logoutAdmin } = await import("../lib/actions.ts");
const { GET: getPhotos } = await import("../app/api/print/photos/route.ts");
const { jar, writes, requestHeaders } = await import(headersModule);
const storage = await import(photosModule);
const validPattern = "321478965";
const form = (pattern) => {
  const data = new FormData();
  if (pattern !== undefined) data.set("pattern", pattern);
  return data;
};
const redirectsTo = (location) => (error) => error.location === location;

beforeEach(() => {
  jar.clear();
  writes.length = 0;
  requestHeaders.delete("x-forwarded-for");
  requestHeaders.delete("x-real-ip");
  auth.clearLoginAttempts("local");
});

test("only the exact staff pattern is accepted, including direct malformed submissions", () => {
  assert.equal(auth.isValidAdminPattern(validPattern), true);
  for (const candidate of [
    undefined, null, 321478965, [3, 2, 1, 4, 7, 8, 9, 6, 5],
    "", "32147896", "3214789655", "321478966", "123456789", "569874123",
    "3-2-1-4-7-8-9-6-5", " 321478965", "321478965\n", new Blob([validPattern]),
  ]) {
    assert.equal(auth.isValidAdminPattern(candidate), false);
  }
});

test("login works without either password environment variable and ignores obsolete values", async (t) => {
  const names = ["ADMIN_PASSWORD", "PHOTOBOOTH_ADMIN_PASSWORD"];
  const original = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, index) => {
    if (original[index] === undefined) delete process.env[name];
    else process.env[name] = original[index];
  }));
  for (const value of [undefined, "obsolete-password"]) {
    for (const name of names) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await assert.rejects(loginAdmin(form(validPattern)), redirectsTo("/print"));
    assert.equal(await auth.verifyAdminSession(), true);
  }
  const { name, value, options } = writes.at(-1);
  assert.equal(name, auth.SESSION_COOKIE);
  assert.equal(auth.verifyAdminSessionToken(value), true);
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, "lax");
  assert.equal(options.path, "/");
  assert.equal(options.maxAge, 8 * 60 * 60);
});

test("invalid, missing, legacy-password, and file fields never issue a session", async () => {
  const legacy = new FormData();
  legacy.set("password", validPattern);
  for (const data of [form(), form("123456789"), legacy, form(new Blob([validPattern]))]) {
    await assert.rejects(loginAdmin(data), redirectsTo("/print?error=1"));
    assert.equal(writes.length, 0);
    assert.equal(await auth.verifyAdminSession(), false);
  }
});

test("five failed attempts block even the correct pattern until the limit expires", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(loginAdmin(form("123456789")), redirectsTo("/print?error=1"));
  }
  await assert.rejects(loginAdmin(form(validPattern)), redirectsTo("/print?error=rate_limit"));
  assert.equal(writes.length, 0);
  now += 15 * 60 * 1000;
  await assert.rejects(loginAdmin(form(validPattern)), redirectsTo("/print"));
  assert.equal(auth.checkLoginRateLimit("local").allowed, true);
});

test("global failures also limit new clients", () => {
  const now = 1_800_000_000_000;
  for (let i = 0; i < 20; i++) auth.recordFailedLoginAttempt(`client-${i}`, now);
  assert.deepEqual(auth.checkLoginRateLimit("new-client", now), {
    allowed: false, retryAfterSeconds: 900,
  });
  for (let i = 0; i < 20; i++) auth.clearLoginAttempts(`client-${i}`);
});

test("sessions reject tampering, expiry, excessive lifetime, and legacy password tokens", () => {
  const now = 1_800_000_000;
  const token = auth.createAdminSessionToken(now);
  const [expiry, signature] = token.split(".");
  assert.equal(auth.verifyAdminSessionToken(token, now), true);
  assert.equal(auth.verifyAdminSessionToken(token, Number(expiry) - 1), true);
  assert.equal(auth.verifyAdminSessionToken(token, Number(expiry)), false);
  assert.equal(auth.verifyAdminSessionToken(token, now - 61), false);
  assert.equal(auth.verifyAdminSessionToken(`${Number(expiry) + 1}.${signature}`, now), false);
  for (const invalid of [undefined, "", validPattern, `${expiry}.${"0".repeat(64)}`, `NaN.${signature}`]) {
    assert.equal(auth.verifyAdminSessionToken(invalid, now), false);
  }
  const legacySignature = createHmac("sha256", validPattern)
    .update(`arcus-kiosk-admin:v2:${expiry}`).digest("hex");
  assert.equal(auth.verifyAdminSessionToken(`${expiry}.${legacySignature}`, now), false);
});

test("production sessions use secure cookies", (t) => {
  const original = process.env.NODE_ENV;
  t.after(() => {
    if (original === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original;
  });
  process.env.NODE_ENV = "production";
  assert.equal(auth.adminCookieOptions().secure, true);
});

test("protected photo listing stays closed before login and after logout", async () => {
  const before = storage.calls;
  assert.equal((await getPhotos()).status, 401);
  assert.equal(storage.calls, before);
  await assert.rejects(loginAdmin(form(validPattern)), redirectsTo("/print"));
  assert.equal((await getPhotos()).status, 200);
  assert.equal(storage.calls, before + 2);
  await assert.rejects(logoutAdmin(), redirectsTo("/print"));
  assert.equal(jar.has(auth.SESSION_COOKIE), false);
  assert.equal((await getPhotos()).status, 401);
  assert.equal(storage.calls, before + 2);
});
