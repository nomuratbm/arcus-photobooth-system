import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const HAT_MATH_DIR = resolve(here, '..');
export const KIOSK_HAT_MATH_DIR = resolve(HAT_MATH_DIR, '../../apps/kiosk/lib/overlay/hat-math');

export const SYNCED_FILES = ['types.ts', 'hat-config.ts', 'index.ts'];

const BANNER = [
  '// AUTO-GENERATED from shared/hat-math — DO NOT EDIT DIRECTLY.',
  '// Run `npm run sync:kiosk` inside shared/hat-math to regenerate.',
  '',
].join('\n');

export function renderSyncedContent(filename) {
  const raw = readFileSync(resolve(HAT_MATH_DIR, filename), 'utf8');
  const kioskSource = raw.replace(/(from ['"]\.\/[^'"]+)\.js(['"])/g, '$1$2');
  return `${BANNER}${kioskSource}`;
}

export function syncKioskHatMath() {
  mkdirSync(KIOSK_HAT_MATH_DIR, { recursive: true });
  for (const file of SYNCED_FILES) {
    writeFileSync(resolve(KIOSK_HAT_MATH_DIR, file), renderSyncedContent(file), 'utf8');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncKioskHatMath();
  console.log(`Synced ${SYNCED_FILES.length} files to ${KIOSK_HAT_MATH_DIR}`);
}
