import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KIOSK_HAT_MATH_DIR,
  SYNCED_FILES,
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
    expect(actual).toBe(renderSyncedContent(filename));
  });
});
