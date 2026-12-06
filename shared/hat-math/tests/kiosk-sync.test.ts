import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KIOSK_HAT_MATH_DIR,
  SYNCED_FILES,
  findUnresolvableOverlaySpecifiers,
  renderSyncedContent,
} from '../scripts/sync-kiosk.mjs';

describe('kiosk hat-math copy stays in sync with shared/hat-math', () => {
  it.each(SYNCED_FILES)('%s matches shared/hat-math source', (filename) => {
    const target = resolve(KIOSK_HAT_MATH_DIR, filename);
    expect(
      existsSync(target),
      `Missing ${target}. Run \`npm run sync:kiosk\` in shared/hat-math.`,
    ).toBe(true);
    const actual = readFileSync(target, 'utf8');
    // Git may check out CRLF while the generated banner uses LF; compare source content.
    const normalizeEol = (value: string) => value.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    expect(normalizeEol(actual)).toBe(normalizeEol(renderSyncedContent(filename)));
  });

  it('kiosk overlay imports resolve under Turbopack', () => {
    // shared/hat-math names `./x.ts` as `./x.js` for NodeNext; Turbopack resolves
    // specifiers literally, so those extensions break `next build` in the kiosk.
    const offenders = findUnresolvableOverlaySpecifiers().map(
      ({ file, specifier }) => `${file.replace(/\\/g, '/').split('/').slice(-2).join('/')} -> ${specifier}`,
    );
    expect(offenders, `Drop the .js extension in: ${offenders.join(', ')}`).toEqual([]);
  });
});
