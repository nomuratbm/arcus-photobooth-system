import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import sharp from 'sharp';
import { HAT_CONFIG, mirrorFace, type Face, type HatConfig } from '../../../shared/hat-math/index.js';
import { applyFrame, applyHats, type PhotoFit, type Verdict } from '../src/compose/index.js';
import { resolveLocalComposeAssets } from './compose-harness.js';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(SERVICE_DIR, '../..');

const PORT = Number(process.env.PORT || 4321);

async function buildBrowserOverlayBundle(): Promise<string> {
  const entrySource = `
    export { drawHatsOverlay, drawHatsOnImageSpace } from './apps/kiosk/lib/overlay/draw-hats.ts';
    export { computeDisplayMapping, prepareFaceForDisplay, mapHatTransformToDisplay } from './apps/kiosk/lib/overlay/display-transform.ts';
    export { HAT_CONFIG, computeHatTransform, mirrorFace, scaleFace } from './shared/hat-math/index.ts';
  `;
  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: REPO_ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
  });
  return result.outputFiles[0].text;
}

const HTML_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ARCUS X-Mas · Live Overlay & Sharp Compose Tester</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0f161d;
      --panel: #17222d;
      --border: #293847;
      --accent: #d9383a;
      --green: #1f7a4c;
      --gold: #e2b857;
      --text: #f3f6f9;
      --muted: #9cb0c3;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
    }
    header {
      padding: 14px 24px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: #121b24;
    }
    header h1 { margin: 0; font-size: 18px; letter-spacing: 0.03em; }
    header span { color: var(--muted); font-size: 13px; }
    main {
      display: grid;
      grid-template-columns: 330px 1fr 1fr;
      gap: 18px;
      padding: 18px 24px;
      max-width: 1640px;
      margin: 0 auto;
    }
    @media (max-width: 1180px) {
      main { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 15px;
      color: var(--gold);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .controls { display: flex; flex-direction: column; gap: 12px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    button, select {
      background: #223140;
      color: var(--text);
      border: 1px solid #384d63;
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary { background: var(--green); border-color: #2ea368; }
    button.accent { background: var(--accent); border-color: #ef5356; }
    button:hover { filter: brightness(1.08); }
    label.slider {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--muted);
    }
    label.slider strong { color: var(--text); float: right; font-variant-numeric: tabular-nums; }
    input[type="range"] { width: 100%; accent-color: var(--gold); }
    .stage-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }
    .viewport {
      position: relative;
      width: 100%;
      max-width: 480px;
      aspect-ratio: 3 / 4;
      background: #090d12;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid var(--border);
      user-select: none;
    }
    .viewport img.source, .viewport video.source {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .mirrored { transform: scaleX(-1); }
    .viewport canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    #handlesCanvas { cursor: grab; }
    #handlesCanvas:active { cursor: grabbing; }
    .hint { font-size: 12px; color: var(--muted); line-height: 1.45; margin: 0; }
    .final-img {
      width: 100%;
      max-width: 480px;
      aspect-ratio: 3 / 4;
      object-fit: contain;
      background: #090d12;
      border-radius: 10px;
      border: 1px solid var(--border);
    }
    pre {
      margin: 0;
      padding: 10px;
      background: #0d131a;
      border-radius: 8px;
      font-size: 11px;
      color: #b9d0e6;
      overflow-x: auto;
    }
  </style>
</head>
<body>
  <header>
    <h1>🎅 ARCUS X-Mas · Live Overlay &amp; Sharp Compositing Visual Tester</h1>
    <span>Runs real <code>apps/kiosk/lib/overlay</code> + <code>services/process-photo/src/compose</code></span>
  </header>
  <main>
    <section class="card controls">
      <h2>1. Source &amp; Controls</h2>
      <div class="row">
        <button id="btnSample" class="primary">Sample Guest Photo</button>
        <button id="btnWebcam">Use My Webcam</button>
      </div>
      <p class="hint">
        Drag the colored dots on the preview (<b>L</b>/<b>R</b> eyes &amp; <b>N</b> nose) to tilt, scale, turn, or push the hat past the top edge!
      </p>
      <div class="row">
        <label style="font-size:13px;display:flex;align-items:center;gap:6px;">
          <input type="checkbox" id="chkMirror" /> Mirror source (<code>-scale-x-100</code>)
        </label>
        <label style="font-size:13px;display:flex;align-items:center;gap:6px;">
          <input type="checkbox" id="chkHandles" checked /> Show landmark handles
        </label>
      </div>
      <div class="row">
        <select id="selVerdict">
          <option value="nice">Verdict: NICE</option>
          <option value="naughty">Verdict: NAUGHTY</option>
        </select>
        <select id="selFit">
          <option value="canvas">photoFit: canvas (1200×1600)</option>
          <option value="window">photoFit: window (1090×1274)</option>
        </select>
      </div>

      <h2 style="margin-top:8px;">2. Tune HAT_CONFIG Live</h2>
      <label class="slider">
        <span>widthPerEyeDistance <strong id="valWidth">2.60</strong></span>
        <input type="range" id="rngWidth" min="1.6" max="4.0" step="0.05" value="2.6" />
      </label>
      <label class="slider">
        <span>brimOffsetPerEyeDistance <strong id="valBrim">1.15</strong></span>
        <input type="range" id="rngBrim" min="0.4" max="2.2" step="0.05" value="1.15" />
      </label>
      <label class="slider">
        <span>yawShift <strong id="valYaw">1.50</strong></span>
        <input type="range" id="rngYaw" min="0" max="3.0" step="0.05" value="1.5" />
      </label>
      <label class="slider">
        <span>anchor.y <strong id="valAnchorY">0.86</strong></span>
        <input type="range" id="rngAnchorY" min="0.60" max="1.00" step="0.01" value="0.86" />
      </label>
      <div class="row">
        <button id="btnReset">Reset Defaults</button>
        <button id="btnRenderSharp" class="accent">Render Sharp Final →</button>
      </div>
      <pre id="cfgOut"></pre>
    </section>

    <section class="card stage-wrap">
      <h2>Live Canvas Overlay (Kiosk Preview)</h2>
      <div class="viewport" id="viewport">
        <img id="sampleImg" class="source" src="/sample.jpg" alt="Sample guest" />
        <video id="webcamVideo" class="source mirrored" playsinline muted style="display:none"></video>
        <canvas id="hatCanvas"></canvas>
        <canvas id="handlesCanvas"></canvas>
      </div>
      <p class="hint" id="liveStats">Loading overlay bundle…</p>
    </section>

    <section class="card stage-wrap">
      <h2>Sharp Final Output (1200×1600 JPEG)</h2>
      <img id="finalImg" class="final-img" alt="Sharp final output" />
      <p class="hint" id="sharpStats">Click "Render Sharp Final →" (or release a dragged landmark) to composite with Sharp.</p>
    </section>
  </main>

  <script type="module">
    import {
      HAT_CONFIG,
      computeDisplayMapping,
      computeHatTransform,
      drawHatsOverlay,
      prepareFaceForDisplay,
    } from '/overlay-bundle.js';

    const sampleFixture = await fetch('/sample-analysis.json').then((r) => r.json());
    let mode = 'sample'; // 'sample' | 'webcam'
    let face = structuredClone(sampleFixture.faces[0]);

    const hatImg = new Image();
    hatImg.src = '/hat.png';
    await new Promise((res) => { hatImg.onload = res; });

    const sampleImg = document.getElementById('sampleImg');
    await new Promise((res) => {
      if (sampleImg.complete) res();
      else sampleImg.onload = res;
    });

    const webcamVideo = document.getElementById('webcamVideo');
    const viewportEl = document.getElementById('viewport');
    const hatCanvas = document.getElementById('hatCanvas');
    const handlesCanvas = document.getElementById('handlesCanvas');
    const hatCtx = hatCanvas.getContext('2d');
    const handlesCtx = handlesCanvas.getContext('2d');

    const chkMirror = document.getElementById('chkMirror');
    const chkHandles = document.getElementById('chkHandles');
    const selVerdict = document.getElementById('selVerdict');
    const selFit = document.getElementById('selFit');
    const rngWidth = document.getElementById('rngWidth');
    const rngBrim = document.getElementById('rngBrim');
    const rngYaw = document.getElementById('rngYaw');
    const rngAnchorY = document.getElementById('rngAnchorY');
    const cfgOut = document.getElementById('cfgOut');
    const liveStats = document.getElementById('liveStats');
    const sharpStats = document.getElementById('sharpStats');
    const finalImg = document.getElementById('finalImg');

    function currentConfig() {
      const cfg = {
        ...HAT_CONFIG,
        widthPerEyeDistance: Number(rngWidth.value),
        brimOffsetPerEyeDistance: Number(rngBrim.value),
        yawShift: Number(rngYaw.value),
        anchor: { x: 0.5, y: Number(rngAnchorY.value) },
      };
      document.getElementById('valWidth').textContent = cfg.widthPerEyeDistance.toFixed(2);
      document.getElementById('valBrim').textContent = cfg.brimOffsetPerEyeDistance.toFixed(2);
      document.getElementById('valYaw').textContent = cfg.yawShift.toFixed(2);
      document.getElementById('valAnchorY').textContent = cfg.anchor.y.toFixed(2);
      cfgOut.textContent = JSON.stringify(cfg, null, 2);
      return cfg;
    }

    function sourceDimensions() {
      if (mode === 'webcam') {
        return { width: webcamVideo.videoWidth || 1280, height: webcamVideo.videoHeight || 720 };
      }
      return { width: sampleImg.naturalWidth, height: sampleImg.naturalHeight };
    }

    function renderLive() {
      const { width: vw, height: vh } = sourceDimensions();
      const cw = viewportEl.clientWidth;
      const ch = viewportEl.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      const mirrored = chkMirror.checked;
      const cfg = currentConfig();

      const mapping = computeDisplayMapping({
        videoWidth: vw,
        videoHeight: vh,
        cssWidth: cw,
        cssHeight: ch,
        dpr,
        mirrored,
        fit: 'cover',
      });

      if (mapping) {
        if (hatCanvas.width !== mapping.backingWidth || hatCanvas.height !== mapping.backingHeight) {
          hatCanvas.width = mapping.backingWidth;
          hatCanvas.height = mapping.backingHeight;
          handlesCanvas.width = mapping.backingWidth;
          handlesCanvas.height = mapping.backingHeight;
        }

        drawHatsOverlay(hatCtx, [face], hatImg, {
          videoWidth: vw,
          videoHeight: vh,
          cssWidth: cw,
          cssHeight: ch,
          dpr,
          mirrored,
          fit: 'cover',
        }, { config: cfg });

        handlesCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        handlesCtx.clearRect(0, 0, cw, ch);

        const dispFace = prepareFaceForDisplay(face, mapping);
        const t = computeHatTransform(dispFace, cfg);
        if (t) {
          liveStats.textContent =
            \`Anchor: (\${t.cx.toFixed(1)}, \${t.cy.toFixed(1)}) px · Width: \${t.width.toFixed(1)} px · Roll: \${t.rotationDeg.toFixed(1)}°\`;
        }

        if (chkHandles.checked) {
          const toCss = (p) => ({
            x: mapping.offsetX + (mirrored ? vw - p.x : p.x) * mapping.scale,
            y: mapping.offsetY + p.y * mapping.scale,
          });
          const pts = [
            { key: 'leftEye', label: 'L', color: '#00e5ff', p: toCss(face.leftEye) },
            { key: 'rightEye', label: 'R', color: '#00ff88', p: toCss(face.rightEye) },
            { key: 'nose', label: 'N', color: '#ffd000', p: toCss(face.nose) },
          ];
          for (const item of pts) {
            handlesCtx.beginPath();
            handlesCtx.arc(item.p.x, item.p.y, 7, 0, Math.PI * 2);
            handlesCtx.fillStyle = item.color;
            handlesCtx.fill();
            handlesCtx.lineWidth = 2;
            handlesCtx.strokeStyle = '#091017';
            handlesCtx.stroke();
            handlesCtx.fillStyle = '#091017';
            handlesCtx.font = 'bold 9px sans-serif';
            handlesCtx.textAlign = 'center';
            handlesCtx.textBaseline = 'middle';
            handlesCtx.fillText(item.label, item.p.x, item.p.y);
          }
        }
      }
      requestAnimationFrame(renderLive);
    }

    // Dragging landmarks in CSS space -> back into raw source pixels
    let draggingKey = null;
    function eventToSourcePoint(ev) {
      const rect = handlesCanvas.getBoundingClientRect();
      const cssX = ev.clientX - rect.left;
      const cssY = ev.clientY - rect.top;
      const { width: vw, height: vh } = sourceDimensions();
      const mapping = computeDisplayMapping({
        videoWidth: vw,
        videoHeight: vh,
        cssWidth: rect.width,
        cssHeight: rect.height,
        mirrored: chkMirror.checked,
        fit: 'cover',
      });
      if (!mapping) return null;
      const dispX = (cssX - mapping.offsetX) / mapping.scale;
      const dispY = (cssY - mapping.offsetY) / mapping.scale;
      return {
        x: chkMirror.checked ? vw - dispX : dispX,
        y: dispY,
        mapping,
        cssX,
        cssY,
      };
    }

    handlesCanvas.addEventListener('pointerdown', (ev) => {
      const hit = eventToSourcePoint(ev);
      if (!hit) return;
      const { width: vw } = sourceDimensions();
      const m = hit.mapping;
      let bestKey = null;
      let bestDist = 24;
      for (const key of ['leftEye', 'rightEye', 'nose']) {
        const p = face[key];
        const px = m.offsetX + (chkMirror.checked ? vw - p.x : p.x) * m.scale;
        const py = m.offsetY + p.y * m.scale;
        const d = Math.hypot(hit.cssX - px, hit.cssY - py);
        if (d < bestDist) {
          bestDist = d;
          bestKey = key;
        }
      }
      if (bestKey) {
        draggingKey = bestKey;
        handlesCanvas.setPointerCapture(ev.pointerId);
      }
    });

    handlesCanvas.addEventListener('pointermove', (ev) => {
      if (!draggingKey) return;
      const pt = eventToSourcePoint(ev);
      if (!pt) return;
      face[draggingKey] = { x: pt.x, y: pt.y };
      const d = Math.hypot(face.rightEye.x - face.leftEye.x, face.rightEye.y - face.leftEye.y);
      const mx = (face.leftEye.x + face.rightEye.x) / 2;
      const my = (face.leftEye.y + face.rightEye.y) / 2;
      face.box = { x: mx - d * 1.15, y: my - d * 1.25, width: d * 2.3, height: d * 3.0 };
    });

    handlesCanvas.addEventListener('pointerup', () => {
      if (draggingKey) {
        draggingKey = null;
        void renderSharpFinal();
      }
    });

    async function captureWebcamJpegBase64() {
      const vw = webcamVideo.videoWidth;
      const vh = webcamVideo.videoHeight;
      const c = document.createElement('canvas');
      c.width = vw;
      c.height = vh;
      const cctx = c.getContext('2d');
      cctx.drawImage(webcamVideo, 0, 0, vw, vh);
      const dataUrl = c.toDataURL('image/jpeg', 0.92);
      return dataUrl.split(',')[1];
    }

    async function renderSharpFinal() {
      sharpStats.textContent = 'Compositing with Sharp…';
      const t0 = performance.now();
      const body = {
        mode,
        mirrored: chkMirror.checked,
        verdict: selVerdict.value,
        photoFit: selFit.value,
        config: currentConfig(),
        face,
        webcamBase64: mode === 'webcam' ? await captureWebcamJpegBase64() : undefined,
      };
      const res = await fetch('/api/render-sharp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        sharpStats.textContent = 'Render failed: ' + (await res.text());
        return;
      }
      const blob = await res.blob();
      finalImg.src = URL.createObjectURL(blob);
      const ms = (performance.now() - t0).toFixed(0);
      sharpStats.textContent = \`Rendered 1200×1600 JPEG with Sharp in \${ms} ms (\${selVerdict.value.toUpperCase()}, \${selFit.value})\`;
    }

    document.getElementById('btnRenderSharp').addEventListener('click', renderSharpFinal);
    selVerdict.addEventListener('change', renderSharpFinal);
    selFit.addEventListener('change', renderSharpFinal);
    chkMirror.addEventListener('change', () => {
      sampleImg.classList.toggle('mirrored', chkMirror.checked);
      webcamVideo.classList.toggle('mirrored', chkMirror.checked);
      void renderSharpFinal();
    });
    for (const el of [rngWidth, rngBrim, rngYaw, rngAnchorY]) {
      el.addEventListener('change', renderSharpFinal);
    }

    document.getElementById('btnReset').addEventListener('click', () => {
      rngWidth.value = String(HAT_CONFIG.widthPerEyeDistance);
      rngBrim.value = String(HAT_CONFIG.brimOffsetPerEyeDistance);
      rngYaw.value = String(HAT_CONFIG.yawShift);
      rngAnchorY.value = String(HAT_CONFIG.anchor.y);
      if (mode === 'sample') face = structuredClone(sampleFixture.faces[0]);
      void renderSharpFinal();
    });

    document.getElementById('btnSample').addEventListener('click', () => {
      mode = 'sample';
      webcamVideo.style.display = 'none';
      sampleImg.style.display = 'block';
      chkMirror.checked = false;
      sampleImg.classList.remove('mirrored');
      face = structuredClone(sampleFixture.faces[0]);
      void renderSharpFinal();
    });

    document.getElementById('btnWebcam').addEventListener('click', async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
          audio: false,
        });
        webcamVideo.srcObject = stream;
        await webcamVideo.play();
        mode = 'webcam';
        sampleImg.style.display = 'none';
        webcamVideo.style.display = 'block';
        chkMirror.checked = true;
        webcamVideo.classList.add('mirrored');
        const vw = webcamVideo.videoWidth || 1280;
        const vh = webcamVideo.videoHeight || 720;
        face = {
          box: { x: vw * 0.38, y: vh * 0.25, width: vw * 0.24, height: vh * 0.45 },
          confidence: 1,
          leftEye: { x: vw * 0.44, y: vh * 0.42 },
          rightEye: { x: vw * 0.56, y: vh * 0.42 },
          nose: { x: vw * 0.50, y: vh * 0.52 },
          mouthLeft: { x: vw * 0.45, y: vh * 0.62 },
          mouthRight: { x: vw * 0.55, y: vh * 0.62 },
        };
        void renderSharpFinal();
      } catch (err) {
        alert('Could not access webcam: ' + err);
      }
    });

    requestAnimationFrame(renderLive);
    void renderSharpFinal();
  </script>
</body>
</html>
`;

async function main() {
  const samplePhoto = readFileSync(resolve(SERVICE_DIR, 'tests/samples/guest_sample.jpg'));
  const sampleJson = readFileSync(resolve(SERVICE_DIR, 'tests/fixtures/analysis/guest_sample.json'), 'utf8');
  const assets = await resolveLocalComposeAssets();
  const overlayBundle = await buildBrowserOverlayBundle();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HTML_PAGE);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/overlay-bundle.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(overlayBundle);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/sample.jpg') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(samplePhoto);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/sample-analysis.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(sampleJson);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/hat.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(assets.hat);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/render-sharp') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          mode: 'sample' | 'webcam';
          mirrored: boolean;
          verdict: Verdict;
          photoFit: PhotoFit;
          config?: HatConfig;
          face: Face;
          webcamBase64?: string;
        };

        let rawPhoto: Buffer =
          body.mode === 'webcam' && body.webcamBase64
            ? Buffer.from(body.webcamBase64, 'base64')
            : samplePhoto;

        const meta = await sharp(rawPhoto).rotate().metadata();
        const width = meta.width ?? 1200;
        let targetFace = body.face;

        if (body.mirrored) {
          rawPhoto = await sharp(rawPhoto).rotate().flop().toBuffer();
          targetFace = mirrorFace(body.face, width);
        }

        const withHats = await applyHats(rawPhoto, [targetFace], assets.hat, {
          config: body.config ?? HAT_CONFIG,
        });
        const framed = await applyFrame(withHats, body.verdict, assets.frames, {
          photoFit: body.photoFit,
        });
        const jpeg = await sharp(framed).jpeg({ quality: 92, mozjpeg: true }).toBuffer();

        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        res.end(jpeg);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(err instanceof Error ? err.stack ?? err.message : String(err));
    }
  });

  server.listen(PORT, () => {
    console.log(`\n🎅 ARCUS Overlay & Compose Visual Tester running at:`);
    console.log(`   http://localhost:${PORT}\n`);
    console.log(`   Loaded assets: ${assets.sourceNote}`);
    console.log(`   Press Ctrl+C to stop.\n`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
