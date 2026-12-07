import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Enable extensionless / directory .ts imports for the real scoring modules (see ts-resolve.mjs).
register('./ts-resolve.mjs', import.meta.url);

const { aggregateRatio } = await import('../lib/scoring/aggregateRatio.ts');
const { verdictFor } = await import('../lib/scoring/verdictFor.ts');
const { SMILE_THRESHOLD } = await import('../lib/scoring/config.ts');

// Landmark geometry mirrors apps/kiosk/tests/detect-faces.test.mjs:
// eyes 40px apart, so smile ratio = mouthWidth / 40 and the turned-face
// ratio = distance(eyeMidpoint, nose) / 40 (threshold 0.75).
const eyes = { leftEye: { x: 40, y: 60 }, rightEye: { x: 80, y: 60 } };
const centeredNose = { nose: { x: 60, y: 85 } }; // offset 25 -> ratio 0.625, usable

const face = (mouthLeft, mouthRight, nose = centeredNose.nose) => ({
  box: { x: 10, y: 20, width: 100, height: 150 },
  confidence: 0.97,
  ...eyes,
  nose,
  mouthLeft,
  mouthRight,
});

const smiling = face({ x: 43, y: 120 }, { x: 77, y: 120 });   // ratio 0.85
const neutral = face({ x: 52, y: 120 }, { x: 68, y: 120 });   // ratio 0.40
const turned = face({ x: 43, y: 120 }, { x: 77, y: 120 }, { x: 100, y: 60 }); // offset 40

test('live meter input: usable frontal faces yield a numeric ratio', () => {
  const ratio = aggregateRatio([smiling]);
  assert.equal(ratio, 0.85);
  // The bar saturates at 1 while the marker sits at the shared threshold, so a
  // 0.85 ratio must land on the Nice side of the same line the verdict uses
  // (calibrated threshold 0.80; see docs/pr-evidence/smile-calibration/).
  assert.ok(SMILE_THRESHOLD > 0 && SMILE_THRESHOLD < ratio);
  assert.equal(verdictFor(ratio), 'nice');
  assert.equal(verdictFor(aggregateRatio([neutral])), 'naughty');
});

test('live meter input: no usable face yields null so the meter hides', () => {
  assert.equal(aggregateRatio([]), null, 'no face detected');
  assert.equal(aggregateRatio([turned]), null, 'face turned past the threshold');
  assert.equal(
    aggregateRatio([{ ...smiling, nose: undefined }]),
    null,
    'pose-aware aggregation requires the nose landmark',
  );
  // verdictFor(null) is null, which is why SmileMeter must not be rendered.
  assert.equal(verdictFor(aggregateRatio([turned])), null);
});

test('live meter input: a group averages every usable face', () => {
  const ratio = aggregateRatio([smiling, neutral]);
  assert.equal(ratio, (0.85 + 0.4) / 2);
  // A turned companion face is excluded rather than counted as zero, so the meter
  // keeps showing the usable mean while the hint row reports multipleFaces.
  assert.equal(aggregateRatio([smiling, turned]), 0.85);
});
