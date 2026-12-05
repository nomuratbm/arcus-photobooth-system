import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SCORING_CONFIG,
  SMILE_THRESHOLD,
  validateScoringConfig,
  validateSmileThreshold,
  verdictFor,
  type ScoringConfig,
  type Verdict,
} from '../index.js';
import type { Verdict as ComposeVerdict } from '../../../services/process-photo/src/compose/apply-frame.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCORING_DIR = path.resolve(__dirname, '..');

describe('shared threshold configuration', () => {
  it('1 & 2. exports a single frozen authoritative threshold configuration', () => {
    expect(Object.isFrozen(SCORING_CONFIG)).toBe(true);
    expect(typeof SCORING_CONFIG.smileThreshold).toBe('number');
    expect(Number.isFinite(SCORING_CONFIG.smileThreshold)).toBe(true);
    expect(SCORING_CONFIG.smileThreshold).toBeGreaterThan(0);
    expect(SMILE_THRESHOLD).toBe(SCORING_CONFIG.smileThreshold);

    // Ensure verdictFor.ts does not hardcode its own numeric threshold literal
    const verdictSource = fs.readFileSync(path.join(SCORING_DIR, 'verdictFor.ts'), 'utf8');
    expect(verdictSource).toContain('SCORING_CONFIG');
    expect(verdictSource).not.toMatch(/0\.\d+/);
  });

  it('3 & 4. verdictFor uses shared config by default and adapts when threshold config changes', () => {
    const threshold = SCORING_CONFIG.smileThreshold;
    expect(verdictFor(threshold)).toBe('nice');
    expect(verdictFor(threshold - 0.001)).toBe('naughty');

    // Raising or lowering the configured threshold changes classification without altering verdictFor
    const stricterConfig: ScoringConfig = { smileThreshold: threshold + 0.2 };
    const looserConfig: ScoringConfig = { smileThreshold: Math.max(0.05, threshold - 0.2) };

    expect(verdictFor(threshold, stricterConfig)).toBe('naughty');
    expect(verdictFor(threshold + 0.2, stricterConfig)).toBe('nice');
    expect(verdictFor(threshold - 0.05, looserConfig)).toBe('nice');
    expect(verdictFor(0.8, 0.85)).toBe('naughty');
    expect(verdictFor(0.85, 0.85)).toBe('nice');
    expect(verdictFor(threshold, {})).toBe('nice');
  });

  it('validates threshold and config overrides cleanly', () => {
    expect(validateSmileThreshold()).toBe(SCORING_CONFIG.smileThreshold);
    expect(validateSmileThreshold(0.8)).toBe(0.8);
    expect(validateScoringConfig()).toEqual(SCORING_CONFIG);
    expect(validateScoringConfig({})).toEqual(SCORING_CONFIG);
    expect(validateScoringConfig({ smileThreshold: 0.9 })).toEqual({ smileThreshold: 0.9 });

    for (const bad of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => validateSmileThreshold(bad)).toThrow(RangeError);
      expect(() => validateScoringConfig({ smileThreshold: bad })).toThrow(RangeError);
      expect(() => verdictFor(0.8, bad)).toThrow(RangeError);
    }

    expect(() => verdictFor(0.8, null as unknown as Partial<ScoringConfig>)).toThrow(RangeError);
    expect(() => verdictFor(0.8, [] as unknown as Partial<ScoringConfig>)).toThrow(RangeError);
    expect(() => verdictFor(0.8, '0.75' as unknown as number)).toThrow(RangeError);
  });
});

describe('verdictFor', () => {
  it('1–3. returns nice at or above threshold and naughty below threshold', () => {
    const t = SMILE_THRESHOLD;
    expect(verdictFor(t + 0.25)).toBe('nice');
    expect(verdictFor(t + Number.EPSILON)).toBe('nice');
    expect(verdictFor(t)).toBe('nice');
    expect(verdictFor(t - Number.EPSILON)).toBe('naughty');
    expect(verdictFor(t - 1e-6)).toBe('naughty');
  });

  it('4 & 5. handles very low and very high valid ratios', () => {
    expect(verdictFor(0)).toBe('naughty');
    expect(verdictFor(1e-9)).toBe('naughty');
    expect(verdictFor(5.0)).toBe('nice');
    expect(verdictFor(1000)).toBe('nice');
  });

  it('6–9. returns null for missing, non-numeric, NaN, Infinity, and negative ratios', () => {
    const invalidRatios = [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -Number.MIN_VALUE,
      -1e-9,
      -0.01,
      -5,
      '0.8',
      {},
      [],
      true,
    ];

    for (const bad of invalidRatios) {
      expect(verdictFor(bad as unknown as number)).toBeNull();
    }
  });

  it('10. is deterministic and leaves caller config objects and SCORING_CONFIG unchanged', () => {
    const customConfig: ScoringConfig = { smileThreshold: 0.85 };
    const configSnapshot = structuredClone(customConfig);

    expect(verdictFor(0.8, customConfig)).toBe('naughty');
    expect(verdictFor(0.85, customConfig)).toBe('nice');
    expect(customConfig).toEqual(configSnapshot);

    const inputs = [0, 0.5, SMILE_THRESHOLD, 1.1, Number.NaN, null, -0.2];
    const first = inputs.map((r) => verdictFor(r));
    const second = inputs.map((r) => verdictFor(r));
    const third = inputs.map((r) => verdictFor(r));
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(verdictFor(SMILE_THRESHOLD)).toBe('nice');
  });
});

describe('integration and purity compatibility', () => {
  it('shares exact Verdict union with downstream Lambda compositing', () => {
    const result: Verdict | null = verdictFor(SMILE_THRESHOLD);
    expect(result).toBe('nice');
    const composeVerdict: ComposeVerdict = result as Verdict;
    expect(composeVerdict).toBe('nice');
  });

  it('has zero runtime dependencies and no browser, DOM, AWS SDK, or env-var imports', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(SCORING_DIR, 'package.json'), 'utf8')
    ) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies).toBeUndefined();

    const prodFiles = ['index.ts', 'types.ts', 'config.ts', 'verdictFor.ts'];
    const forbiddenPattern =
      /(@aws-sdk|aws-lambda|\bwindow\b|\bdocument\b|\bnavigator\b|\bfetch\b|process\.env|node:fs|sharp)/;

    for (const file of prodFiles) {
      const content = fs.readFileSync(path.join(SCORING_DIR, file), 'utf8');
      expect(content).not.toMatch(forbiddenPattern);
    }
  });
});
