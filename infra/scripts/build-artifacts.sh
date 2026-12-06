#!/usr/bin/env bash
set -euo pipefail

# Local authoring only: this script never uploads artifacts or invokes AWS APIs.
# A digest-pinned, locally available Lambda Node 24 image is required for builds.
# --validate checks source/lock invariants only; it is not native acceptance.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
if command -v cygpath >/dev/null; then ROOT="$(cygpath -am "$ROOT")"; fi
ARCH=arm64
SERVICE=all
MODE=build
IMAGE="${LAMBDA_BUILD_IMAGE:-}"
# Native smoke host: 'docker' runs the smoke inside a digest-pinned Lambda image; 'runner'
# runs it directly on the current machine, which must already be a matching Linux arm64
# glibc Node 24 environment (e.g. a GitHub Actions ubuntu-24.04-arm CI runner).
SMOKE="${ARTIFACT_SMOKE:-docker}"
ALLOW_DIRTY=false
export AWS_PAGER='' MSYS_NO_PATHCONV=1

usage() {
  printf '%s\n' 'Usage: build-artifacts.sh [--validate] [--arch arm64] [--service all|process-photo|process-photo-stub|presign|ws-connect|ws-disconnect] [--smoke docker|runner] [--image public.ecr.aws/lambda/nodejs@sha256:DIGEST] [--allow-dirty]'
}
fail() { printf 'Artifact build blocked: %s\n' "$*" >&2; exit 1; }
while (($#)); do
  case "$1" in
    --validate) MODE=validate; shift ;;
    --arch|--service|--image|--smoke)
      (($# >= 2)) || fail "Missing value for $1"
      case "$1" in --arch) ARCH="$2";; --service) SERVICE="$2";; --image) IMAGE="$2";; --smoke) SMOKE="$2";; esac
      shift 2 ;;
    --allow-dirty) ALLOW_DIRTY=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail "Unknown argument: $1" ;;
  esac
done
[[ "$ARCH" == arm64 ]] || fail 'Only the approved arm64 target is supported; x64 requires separate testing.'
case "$SERVICE" in all|process-photo|process-photo-stub|presign|ws-connect|ws-disconnect) ;; *) fail 'Unknown service';; esac
[[ "$SMOKE" == docker || "$SMOKE" == runner ]] || fail '--smoke must be docker or runner'
command -v node >/dev/null || fail 'Node.js 24 is required'
node -e 'if (process.versions.node.split(".")[0] !== "24") throw Error("Node.js 24 is required")'

node --input-type=module - "$ROOT" <<'NODE'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const root = process.argv[2];
let sharpVersion;
for (const service of ['process-photo', 'process-photo-stub', 'presign', 'ws-connect', 'ws-disconnect']) {
  const dir = join(root, 'services', service);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')));
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json')));
  assert.equal(lock.lockfileVersion, 3, `${service}: lockfile v3 required`);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies, `${service}: stale dependency lock`);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies, `${service}: stale dev lock`);
  assert.match(pkg.scripts.build, /--target=node24\b/, `${service}: wrong build target`);
  assert.doesNotMatch(pkg.scripts.build, /--external:(?:@aws-sdk|dotenv)/, `${service}: runtime dependencies must be bundled`);
  if (!service.startsWith('process-photo')) continue;
  const version = pkg.dependencies.sharp;
  assert.match(version, /^\d+\.\d+\.\d+$/, `${service}: Sharp must be exact`);
  assert.equal(lock.packages['node_modules/sharp'].version, version);
  const optional = lock.packages['node_modules/sharp'].optionalDependencies;
  for (const name of ['@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64']) {
    assert.equal(lock.packages[`node_modules/${name}`]?.version, optional[name], `${service}: missing/mismatched native lock`);
    assert.ok(lock.packages[`node_modules/${name}`]?.integrity, `${service}: missing native integrity`);
  }
  sharpVersion ??= version;
  assert.equal(version, sharpVersion, 'Both renderers must use the same Sharp version');
}
console.log('Source/lockfile checks passed (not Linux artifact acceptance).');
NODE
[[ "$MODE" == validate ]] && exit 0

for tool in npm git node python; do command -v "$tool" >/dev/null || fail "Required tool unavailable: $tool"; done
if [[ "$SMOKE" == docker ]]; then
  [[ "$IMAGE" =~ ^public\.ecr\.aws/lambda/nodejs@sha256:[a-f0-9]{64}$ ]] || fail 'Supply a digest-pinned Lambda Node.js image via --image or LAMBDA_BUILD_IMAGE for --smoke docker.'
  command -v docker >/dev/null || fail 'Docker engine required for --smoke docker'
  docker info >/dev/null || fail 'Docker engine is unavailable'
  docker image inspect "$IMAGE" >/dev/null || fail 'The pinned image must already be available locally; no implicit image pull is performed.'
else
  # runner mode: the current host must already be the Lambda-matching platform. Fail closed otherwise.
  node -e 'const a=require("node:assert/strict");a.equal(process.platform,"linux","native smoke requires a Linux host");a.equal(process.arch,"arm64","native smoke requires an arm64 host");a.equal(process.versions.node.split(".")[0],"24","Node.js 24 is required");a.ok(process.report.getReport().header.glibcVersionRuntime,"a glibc runtime is required")' || fail '--smoke runner requires a matching Linux arm64 glibc Node 24 environment (e.g. a CI arm64 runner)'
fi
DIRTY=false
[[ -z "$(git -C "$ROOT" status --porcelain)" ]] || DIRTY=true
[[ "$DIRTY" == false || "$ALLOW_DIRTY" == true ]] || fail 'Commit the reviewed source first, or use --allow-dirty for non-release artifacts.'
COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
mkdir -p "$ROOT/infra/.build/artifacts"
RUN_DIR="$(mktemp -d "$ROOT/infra/.build/artifacts/run-XXXXXXXX")"
printf 'Artifacts and retained build evidence: %s\n' "$RUN_DIR"

# Fresh, locked installs are necessary because this repository does not hoist packages.
for package in shared/hat-math shared/scoring shared/lib services/process-photo services/process-photo-stub services/presign services/ws-connect services/ws-disconnect apps/kiosk; do
  npm --prefix "$ROOT/$package" ci --no-audit --no-fund
done
for package in shared/hat-math shared/scoring shared/lib services/process-photo services/process-photo-stub services/presign; do
  npm --prefix "$ROOT/$package" run typecheck
  npm --prefix "$ROOT/$package" test -- --maxWorkers=2
done
npm --prefix "$ROOT/shared/lib" run build
npm --prefix "$ROOT/services/ws-connect" test
npm --prefix "$ROOT/services/ws-disconnect" test

SERVICES=(process-photo process-photo-stub presign ws-connect ws-disconnect)
[[ "$SERVICE" == all ]] || SERVICES=("$SERVICE")
# Native smoke program: handler import + a 1200x3600 Sharp composition. Executed identically
# inside the pinned Lambda image (docker) or directly on the arm64 runner. No network/credentials.
SMOKE_JS='
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
assert.equal(process.platform, "linux"); assert.equal(process.arch, "arm64");
assert.equal(process.versions.node.split(".")[0], "24");
assert.ok(process.report.getReport().header.glibcVersionRuntime);
const handler = await import("./index.mjs"); assert.equal(typeof handler.handler, "function");
if (existsSync("./node_modules/sharp")) {
  const {default: sharp} = await import("sharp");
  const jpeg = await sharp({create:{width:1200,height:3600,channels:3,background:"#0b2a1e"}})
    .composite([{input:await sharp({create:{width:100,height:100,channels:3,background:"red"}}).png().toBuffer(),left:55,top:83}]).jpeg().toBuffer();
  assert.deepEqual(((m)=>[m.format,m.width,m.height])(await sharp(jpeg).metadata()), ["jpeg",1200,3600]);
}
console.log(JSON.stringify({nativeSmoke:true,node:process.versions.node,architecture:process.arch,platform:process.platform}));
'
for service in "${SERVICES[@]}"; do
  SERVICE_DIR="$ROOT/services/$service"
  STAGE="$RUN_DIR/$service/package"
  mkdir -p "$STAGE"
  npm --prefix "$SERVICE_DIR" run build
  cp "$SERVICE_DIR/dist/index.mjs" "$STAGE/index.mjs"
  cp "$SERVICE_DIR/dist/meta.json" "$RUN_DIR/$service/bundle-meta.json"
  node --input-type=module - "$SERVICE_DIR/dist/meta.json" "$service" <<'NODE'
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import assert from 'node:assert/strict';
const meta = JSON.parse(readFileSync(process.argv[2]));
for (const output of Object.values(meta.outputs)) {
  for (const dep of output.imports) assert.ok(dep.external && (isBuiltin(dep.path) || dep.path === 'sharp'), `Unbundled runtime dependency: ${dep.path}`);
  for (const [path, contribution] of Object.entries(output.inputs)) {
    if (contribution.bytesInOutput) assert.doesNotMatch(path, /bedrock|src\/composite\.ts|src\/frame-layout\.ts/, 'Legacy processing entered bundle');
  }
}
NODE
  if [[ "$service" == process-photo* ]]; then
    NATIVE="$RUN_DIR/$service/native-install"
    mkdir -p "$NATIVE"
    cp "$SERVICE_DIR/package.json" "$NATIVE/package.json"
    cp "$SERVICE_DIR/package-lock.json" "$NATIVE/package-lock.json"
    npm --prefix "$NATIVE" ci --omit=dev --include=optional --ignore-scripts --os=linux --cpu=arm64 --libc=glibc --no-audit --no-fund
    # Copy only Sharp's resolved runtime closure, not legacy SDK or developer binaries.
    node --input-type=module - "$NATIVE" "$STAGE" <<'NODE'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
const root = resolve(process.argv[2]);
const target = resolve(process.argv[3]);
const copied = new Map();
function locate(name, from) {
  let dir = from;
  while (dir === root || dir.startsWith(root + sep)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    dir = dirname(dir);
  }
}
function copy(name, from, optional = false) {
  const src = locate(name, from);
  if (!src && optional) return;
  assert.ok(src, `Missing runtime dependency ${name}`);
  const pkg = JSON.parse(readFileSync(join(src, 'package.json')));
  const compatible = (!pkg.os || pkg.os.includes('linux')) && (!pkg.cpu || pkg.cpu.includes('arm64')) && (!pkg.libc || pkg.libc.includes('glibc'));
  if (!compatible && optional) return;
  assert.ok(compatible, `Wrong native platform: ${name}`);
  if (copied.has(name)) { assert.equal(copied.get(name), pkg.version, `Conflicting dependency versions for ${name}`); return; }
  copied.set(name, pkg.version);
  const dest = join(target, 'node_modules', name);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true, filter: (path) => path === src || !path.slice(src.length + 1).split(sep).includes('node_modules') });
  const optionalDeps = pkg.optionalDependencies ?? {};
  for (const dep of Object.keys({ ...pkg.dependencies, ...optionalDeps }).sort()) copy(dep, src, dep in optionalDeps);
}
copy('sharp', root);
for (const name of ['@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64']) assert.ok(copied.has(name), `Missing Linux binding: ${name}`);
writeFileSync(join(target, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: { sharp: copied.get('sharp') } }, null, 2) + '\n');
writeFileSync(join(target, '..', 'native-closure.json'), JSON.stringify(Object.fromEntries(copied), null, 2) + '\n');
NODE
  fi
  # No network or credentials are available to the smoke environment. Only the package is used.
  if [[ "$SMOKE" == docker ]]; then
    MOUNT_STAGE="$STAGE"
    if command -v cygpath >/dev/null; then MOUNT_STAGE="$(cygpath -am "$STAGE")"; fi
    docker run --rm --network none --read-only --tmpfs /tmp:rw --platform linux/arm64 \
      --mount "type=bind,source=$MOUNT_STAGE,target=/var/task,readonly" --workdir /var/task \
      --env AWS_EC2_METADATA_DISABLED=true --env AWS_REGION=ap-southeast-1 \
      --entrypoint node "$IMAGE" --input-type=module -e "$SMOKE_JS" | tee "$RUN_DIR/$service/smoke.json"
  else
    ( cd "$STAGE" && AWS_EC2_METADATA_DISABLED=true AWS_REGION=ap-southeast-1 node --input-type=module -e "$SMOKE_JS" ) | tee "$RUN_DIR/$service/smoke.json"
  fi
  # Sorted entries and fixed timestamps make the ZIP reproducible with a fixed Python/zlib toolchain.
  python - "$STAGE" "$RUN_DIR/$service.zip" <<'PY'
import pathlib, sys, zipfile
root, output = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
files = sorted(p for p in root.rglob('*') if p.is_file())
if sum(p.stat().st_size for p in files) > 250 * 1024 * 1024:
    raise SystemExit('Uncompressed Lambda package exceeds 250 MiB')
with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in files:
        if path.is_symlink(): raise SystemExit('Package symlinks are not allowed')
        entry = zipfile.ZipInfo(path.relative_to(root).as_posix(), date_time=(1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
if output.stat().st_size > 50 * 1024 * 1024:
    raise SystemExit('Compressed Lambda package exceeds the conservative 50 MiB gate')
PY
done
node --input-type=module - "$RUN_DIR" "$COMMIT" "$DIRTY" "$IMAGE" "$SMOKE" "${SERVICES[@]}" <<'NODE'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const [dir, commit, dirty, image, smokeMode, ...services] = process.argv.slice(2);
const hostInfo = () => ({
  platform: process.platform,
  arch: process.arch,
  node: process.versions.node,
  glibc: process.report.getReport().header.glibcVersionRuntime,
  runner: process.env.CI === 'true' ? (process.env.RUNNER_NAME || 'ci-runner') : null,
});
const artifacts = services.map(service => {
  const zipPath = resolve(dir, `${service}.zip`);
  const bytes = readFileSync(zipPath);
  const smokeEnvironment = smokeMode === 'runner'
    ? { kind: 'ci-runner', ...hostInfo() }
    : { kind: 'docker-image', detail: image };
  return { service, commit, architecture: 'arm64', runtime: 'nodejs24.x', zipPath,
    sha256: createHash('sha256').update(bytes).digest('hex'), compressedBytes: bytes.length,
    nativeSmoke: true, smokeEnvironment, sourceDirty: dirty === 'true' };
});
writeFileSync(join(dir, 'artifact-manifest.json'), JSON.stringify({ schemaVersion: 1, artifacts }, null, 2) + '\n');
console.log(`Manifest written: ${join(dir, 'artifact-manifest.json')}`);
if (dirty === 'true') console.log('Dirty-source artifacts are local verification only, not promotable releases.');
NODE
