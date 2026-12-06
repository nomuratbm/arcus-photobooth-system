import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const HAT_MATH_DIR = resolve(here, '..');
export const KIOSK_OVERLAY_DIR = resolve(HAT_MATH_DIR, '../../apps/kiosk/lib/overlay');
export const KIOSK_HAT_MATH_DIR = resolve(KIOSK_OVERLAY_DIR, 'hat-math');

export const SYNCED_FILES = ['types.ts', 'hat-config.ts', 'index.ts'];

const BANNER = [
  '// AUTO-GENERATED from shared/hat-math — DO NOT EDIT DIRECTLY.',
  '// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.',
  '',
].join('\n');

/**
 * Relative specifiers that carry a JavaScript extension.
 *
 * shared/hat-math is compiled under NodeNext, where `./types.js` is the correct
 * way to name `./types.ts`. The kiosk is bundled by Turbopack, which resolves
 * specifiers literally and has no such remapping, so a copied `.js` specifier
 * fails the build with "Module not found: Can't resolve './x.js'".
 */
const JS_LIKE_EXTENSIONS = ['.js', '.jsx', '.mjs'];
const RELATIVE_SPECIFIER =
  /\b(?:from|import|require)\s*\(?\s*(['"])(\.[^'"]*?)\1/g;
const RELATIVE_JS_SPECIFIER =
  /(\b(?:from|import|require)\s*\(?\s*)(['"])(\.[^'"]*?)\.(?:js|jsx|mjs)(\2)/g;

/** Rewrites NodeNext-style `./x.js` specifiers to `./x` for the kiosk copy. */
function stripJsExtensions(source) {
  return source.replace(RELATIVE_JS_SPECIFIER, (_match, prefix, quote, pathOnly) =>
    `${prefix}${quote}${pathOnly}${quote}`,
  );
}

export function renderSyncedContent(filename) {
  const raw = readFileSync(resolve(HAT_MATH_DIR, filename), 'utf8');
  return `${BANNER}${stripJsExtensions(raw)}`;
}

function listSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listSourceFiles(path));
    else if (['.ts', '.tsx', '.js', '.jsx', '.mjs'].includes(extname(entry.name))) files.push(path);
  }
  return files;
}

/**
 * Finds kiosk overlay specifiers that no bundler can resolve: a relative
 * `./x.js` where only `./x.ts` exists on disk.
 */
export function findUnresolvableOverlaySpecifiers(dir = KIOSK_OVERLAY_DIR) {
  const offenders = [];
  for (const file of listSourceFiles(dir)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(RELATIVE_SPECIFIER)) {
      const specifier = match[2];
      if (!JS_LIKE_EXTENSIONS.includes(extname(specifier))) continue;
      if (existsSync(resolve(dirname(file), specifier))) continue;
      offenders.push({ file, specifier });
    }
  }
  return offenders;
}

export function syncKioskHatMath() {
  mkdirSync(KIOSK_HAT_MATH_DIR, { recursive: true });
  for (const file of SYNCED_FILES) {
    const target = resolve(KIOSK_HAT_MATH_DIR, file);
    writeFileSync(target, matchExistingEol(renderSyncedContent(file), target), 'utf8');
  }
}

/**
 * Keeps the line endings already in the target file. Git checks these out as
 * CRLF on Windows while the banner is LF, so writing raw LF would leave
 * `git status` reporting all three synced files as modified after every run.
 */
function matchExistingEol(content, target) {
  const crlf = String.fromCharCode(13, 10);
  const lf = String.fromCharCode(10);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (!existing.includes(crlf)) return content;
  return content.split(crlf).join(lf).split(lf).join(crlf);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncKioskHatMath();
  console.log(`Synced ${SYNCED_FILES.length} files to ${KIOSK_HAT_MATH_DIR}`);
  const offenders = findUnresolvableOverlaySpecifiers();
  if (offenders.length > 0) {
    console.error(
      '\nTurbopack cannot resolve these relative specifiers in apps/kiosk/lib/overlay '
        + '(drop the .js extension, the files are .ts):',
    );
    for (const { file, specifier } of offenders) {
      console.error(`  ${displayPath(file)} -> ${specifier}`);
    }
    process.exitCode = 1;
  }
}

/** Repo-relative path with forward slashes, for readable console output. */
function displayPath(path) {
  const normalized = path.replace(/\\/g, '/');
  const marker = '/apps/kiosk/';
  const index = normalized.lastIndexOf(marker);
  return index === -1 ? normalized : normalized.slice(index + 1);
}
