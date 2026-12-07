import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Enable extensionless / directory .ts imports for the real kiosk module (see ts-resolve.mjs).
register('./ts-resolve.mjs', import.meta.url);

// Stub the only browser global detect-faces.ts touches at runtime so the real module loads.
globalThis.ImageBitmap = class ImageBitmap {};

const { createFaceDetector } = await import('../lib/vision/detect-faces.ts');

class MockWorker {
  constructor() { this.listeners = []; this.sent = []; }
  addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((f) => f !== fn); }
  postMessage(msg, transfer) { this.sent.push({ msg, transfer }); this.lastId = msg.id; }
  terminate() { this.terminated = true; }
  emit(data) { for (const fn of [...this.listeners]) fn({ data }); }
}

// One YuNet row = 15 values: box(x,y,w,h), 5 landmarks (10 coords), confidence.
// Order matches detect-faces.ts: leftEye, rightEye, nose, mouthLeft, mouthRight.
const row = [
  10, 20, 100, 150,          // box
  40, 60, 80, 60,            // leftEye, rightEye
  60, 85,                    // nose
  45, 120, 75, 120,          // mouthLeft, mouthRight
  0.97,                      // confidence
];

test('createFaceDetector decodes a face and scales detector coords into frame space', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  // Frame 400x1200, detector ran at 200x600 -> scale 2x on both axes.
  const p = det.detectFaces({ width: 400, height: 1200 });
  assert.equal(w.lastId, 0, 'the detect request carries an id');
  assert.equal(w.sent[0].msg.kind, 'detect');
  assert.deepEqual(w.sent[0].transfer, [], 'ImageData frames are not transferred');
  w.emit({ kind: 'faces', id: w.lastId, rows: Float32Array.from(row), width: 200, height: 600 });
  const faces = await p;

  assert.equal(faces.length, 1);
  const f = faces[0];
  assert.deepEqual(f.box, { x: 20, y: 40, width: 200, height: 300 });
  assert.deepEqual(f.leftEye, { x: 80, y: 120 });
  assert.deepEqual(f.rightEye, { x: 160, y: 120 });
  assert.deepEqual(f.nose, { x: 120, y: 170 });
  assert.deepEqual(f.mouthLeft, { x: 90, y: 240 });
  assert.deepEqual(f.mouthRight, { x: 150, y: 240 });
  // confidence passes through unscaled but is stored in a Float32Array, so it round-trips
  // through 32-bit precision.
  assert.equal(f.confidence, Math.fround(0.97));
});

test('decodes multiple faces from a single buffer', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 }); // 1:1 scale
  w.emit({
    kind: 'faces', id: w.lastId, width: 200, height: 600,
    rows: Float32Array.from([...row, ...row.map((v) => v + 1)]),
  });
  const faces = await p;
  assert.equal(faces.length, 2);
  assert.deepEqual(faces[0].box, { x: 10, y: 20, width: 100, height: 150 });
  assert.deepEqual(faces[1].box, { x: 11, y: 21, width: 101, height: 151 });
});

test('rejects a row buffer whose length is not a multiple of 15', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 });
  w.emit({ kind: 'faces', id: w.lastId, width: 200, height: 600, rows: Float32Array.from(row.slice(0, 14)) });
  await assert.rejects(p, /Invalid YuNet detection result/);
});

test('propagates a worker detection-error as a rejection', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 });
  w.emit({ kind: 'detection-error', id: w.lastId });
  await assert.rejects(p, /Face detection failed/);
});

test('ignores messages for unknown or already-settled request ids', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 });
  w.emit({ kind: 'faces', id: 999, width: 200, height: 600, rows: Float32Array.from(row) });
  w.emit({ kind: 'faces', id: w.lastId, width: 200, height: 600, rows: Float32Array.from(row) });
  const faces = await p; // resolves only from the matching id
  assert.equal(faces.length, 1);
});

test('dispose terminates the worker and rejects pending requests', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 });
  det.dispose();
  assert.equal(w.terminated, true);
  await assert.rejects(p, /Face detector is closed/);
});

test('forwards mode and includeSmile options and attaches smileScores when returned', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 }, { mode: 'still', includeSmile: true });
  assert.equal(w.sent[0].msg.mode, 'still');
  assert.equal(w.sent[0].msg.includeSmile, true);

  w.emit({
    kind: 'faces',
    id: w.lastId,
    width: 200,
    height: 600,
    rows: Float32Array.from([...row, ...row.map((v) => v + 1)]),
    smileScores: Float32Array.from([0.88, 0.12]),
  });

  const faces = await p;
  assert.equal(faces.length, 2);
  assert.equal(faces[0].smileScore, Math.fround(0.88));
  assert.equal(faces[1].smileScore, Math.fround(0.12));
});

test('omits smileScore when worker does not return smileScores or length mismatches', async () => {
  const w = new MockWorker();
  const det = createFaceDetector(w);
  const p = det.detectFaces({ width: 200, height: 600 }, { mode: 'live', includeSmile: false });
  assert.equal(w.sent[0].msg.mode, 'live');
  assert.equal(w.sent[0].msg.includeSmile, false);

  w.emit({
    kind: 'faces',
    id: w.lastId,
    width: 200,
    height: 600,
    rows: Float32Array.from(row),
    smileScores: Float32Array.from([0.5, 0.6]), // mismatched length
  });

  const faces = await p;
  assert.equal(faces.length, 1);
  assert.equal('smileScore' in faces[0], false);
});
