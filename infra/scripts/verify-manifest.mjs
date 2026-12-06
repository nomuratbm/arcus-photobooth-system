#!/usr/bin/env node
// Prompt 09 gate: verify the generated artifact manifest is well-formed AND every recorded
// SHA-256 / byte size actually matches the ZIP on disk. Dependency-free (no ajv, no network),
// so it runs the same in CI and locally. This does NOT touch AWS or upload anything.
//
// Usage: node infra/scripts/verify-manifest.mjs <path/to/artifact-manifest.json> [artifactRoot]
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, isAbsolute, basename, dirname } from 'node:path';
import assert from 'node:assert/strict';

const [manifestArg, rootArg] = process.argv.slice(2);
assert.ok(manifestArg, 'usage: verify-manifest.mjs <manifest.json> [artifactRoot]');
const base = rootArg ? resolve(rootArg) : process.cwd();
const manifest = JSON.parse(readFileSync(manifestArg, 'utf8'));

const SERVICES = new Set(['process-photo', 'process-photo-stub', 'presign', 'ws-connect', 'ws-disconnect']);
const HEX64 = /^[a-f0-9]{64}$/;
const COMMIT40 = /^[a-f0-9]{40}$/;
const DIGEST = /^public\.ecr\.aws\/lambda\/nodejs@sha256:[a-f0-9]{64}$/;
const MAX_COMPRESSED = 50 * 1024 * 1024; // conservative Lambda ZIP gate enforced by build-artifacts.sh

assert.equal(manifest.schemaVersion, 1, 'schemaVersion must be 1');
assert.ok(Array.isArray(manifest.artifacts), 'artifacts must be an array');
assert.ok(manifest.artifacts.length >= 1 && manifest.artifacts.length <= 5, 'artifacts must have 1..5 entries');

for (const a of manifest.artifacts) {
  assert.ok(SERVICES.has(a.service), `unknown service: ${a.service}`);
  assert.match(a.commit ?? '', COMMIT40, `${a.service}: commit must be 40 hex chars`);
  assert.equal(a.architecture, 'arm64', `${a.service}: architecture must be arm64`);
  assert.equal(a.runtime, 'nodejs24.x', `${a.service}: runtime must be nodejs24.x`);
  assert.equal(a.nativeSmoke, true, `${a.service}: nativeSmoke must be true (no smoke, no artifact)`);
  assert.equal(typeof a.sourceDirty, 'boolean', `${a.service}: sourceDirty must be boolean`);

  const env = a.smokeEnvironment;
  assert.ok(env && typeof env === 'object', `${a.service}: smokeEnvironment is required`);
  if (env.kind === 'ci-runner') {
    assert.equal(env.platform, 'linux', `${a.service}: ci-runner smoke must be linux`);
    assert.equal(env.arch, 'arm64', `${a.service}: ci-runner smoke must be arm64`);
    assert.match(env.node ?? '', /^24\./, `${a.service}: ci-runner smoke must run Node 24`);
    assert.ok(typeof env.glibc === 'string' && env.glibc.length >= 1, `${a.service}: ci-runner smoke must record glibc`);
  } else if (env.kind === 'docker-image') {
    assert.match(env.detail ?? '', DIGEST, `${a.service}: docker-image smoke needs a digest-pinned Lambda image`);
  } else {
    assert.fail(`${a.service}: smokeEnvironment.kind must be 'ci-runner' or 'docker-image'`);
  }

  assert.match(a.sha256 ?? '', HEX64, `${a.service}: sha256 format`);
  assert.ok(typeof a.zipPath === 'string' && a.zipPath.endsWith('.zip'), `${a.service}: zipPath must end with .zip`);
  // The manifest records the CI runner's absolute zipPath; when re-verifying a downloaded
  // artifact set, fall back to the same-named ZIP next to the manifest (or under artifactRoot).
  // Still verifies the real bytes -- this only locates the local copy, it never relaxes a gate.
  const candidates = [a.zipPath];
  if (isAbsolute(a.zipPath)) candidates.push(resolve(base, basename(a.zipPath)));
  candidates.push(resolve(base, a.zipPath), resolve(dirname(manifestArg), basename(a.zipPath)));
  const zip = candidates.map((c) => resolve(c)).find((c) => existsSync(c));
  assert.ok(zip, `${a.service}: ZIP not found (checked: ${candidates.join(', ')})`);
  const bytes = readFileSync(zip);
  assert.equal(a.compressedBytes, bytes.length, `${a.service}: compressedBytes does not match the ZIP on disk`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), a.sha256, `${a.service}: SHA-256 does not match the ZIP on disk`);
  assert.ok(bytes.length <= MAX_COMPRESSED, `${a.service}: ZIP exceeds the 50 MiB compressed gate`);
}

console.log(`Manifest verified: ${manifest.artifacts.length} artifact(s); schema fields present and SHA-256/byte sizes match the ZIPs.`);
