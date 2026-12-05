import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import sharp from 'sharp';
import {
  HAT_CONFIG,
  mirrorFace,
  scaleFace,
  type Face,
  type HatConfig,
} from '../../../shared/hat-math/index.js';
import {
  applyFrame,
  applyHats,
  FRAME_WINDOW,
  OUTPUT_SIZE,
  type PhotoFit,
  type Verdict,
} from '../src/compose/index.js';
import {
  buildDefaultShowcaseCases,
  renderContactSheet,
  resolveLocalComposeAssets,
} from './compose-harness.js';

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
  <title>ARCUS · X-Mas Photobooth Studio</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&family=Mountains+of+Christmas:wght@700&family=Outfit:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      color-scheme: dark;
      --ink: #0b2a1c;
      --ink-deep: #071d13;
      --panel: rgba(13, 47, 31, 0.86);
      --panel-elev: rgba(19, 64, 43, 0.92);
      --border: rgba(242, 193, 78, 0.22);
      --border-strong: rgba(242, 193, 78, 0.5);
      --paper: #fff8ee;
      --muted: #b6ccbe;
      --gold: #f2c14e;
      --gold-dim: rgba(242, 193, 78, 0.14);
      --berry: #c0272d;
      --nice: #2e9e5b;
      --font-display: "Mountains of Christmas", Georgia, serif;
      --font-sans: "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      font-family: var(--font-sans);
      color: var(--paper);
      background:
        radial-gradient(circle at 18% 0%, rgba(46, 158, 91, 0.22) 0%, transparent 45%),
        radial-gradient(circle at 85% 8%, rgba(192, 39, 45, 0.18) 0%, transparent 42%),
        radial-gradient(circle at top, #14452d 0%, var(--ink) 68%, var(--ink-deep) 100%);
      background-attachment: fixed;
    }

    /* Top Bar */
    header.topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 24px;
      background: rgba(7, 29, 19, 0.88);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand-badge {
      width: 36px;
      height: 36px;
      border-radius: 10px;
      display: grid;
      place-items: center;
      background: linear-gradient(135deg, var(--berry), #8f181d);
      border: 1px solid rgba(255, 248, 238, 0.28);
      font-size: 20px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
    }
    .brand h1 {
      margin: 0;
      font-family: var(--font-display);
      font-size: 26px;
      letter-spacing: 0.03em;
      color: var(--paper);
      line-height: 1;
    }
    .brand small {
      display: block;
      font-family: var(--font-sans);
      font-size: 11px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--gold);
      margin-top: 2px;
    }

    .nav-tabs {
      display: flex;
      gap: 6px;
      background: rgba(7, 24, 16, 0.75);
      padding: 4px;
      border-radius: 999px;
      border: 1px solid var(--border);
    }
    .nav-tab {
      border: none;
      background: transparent;
      color: var(--muted);
      font-family: var(--font-sans);
      font-size: 13px;
      font-weight: 600;
      padding: 7px 16px;
      border-radius: 999px;
      cursor: pointer;
      transition: all 0.16s ease;
    }
    .nav-tab.active {
      background: var(--gold);
      color: var(--ink-deep);
      box-shadow: 0 2px 10px rgba(242, 193, 78, 0.3);
    }

    .status-pill {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--muted);
      background: rgba(7, 24, 16, 0.65);
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 999px;
    }

    /* Studio Layout */
    .studio-grid {
      display: grid;
      grid-template-columns: 360px 1fr;
      gap: 20px;
      max-width: 1680px;
      margin: 0 auto;
      padding: 20px 24px 36px;
      align-items: start;
    }
    @media (max-width: 1120px) {
      .studio-grid { grid-template-columns: 1fr; }
    }

    .panel {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.28);
      backdrop-filter: blur(10px);
    }
    .section-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin: 0 0 10px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.12em;
      color: var(--gold);
    }
    .divider {
      height: 1px;
      background: var(--border);
      margin: 16px 0;
    }

    /* Buttons & Segmented Controls */
    .preset-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 600;
      padding: 8px 12px;
      border-radius: 10px;
      border: 1px solid rgba(255, 248, 238, 0.16);
      background: rgba(9, 32, 21, 0.72);
      color: var(--paper);
      cursor: pointer;
      transition: all 0.14s ease;
      text-decoration: none;
    }
    .btn:hover {
      border-color: var(--border-strong);
      background: rgba(22, 68, 46, 0.85);
    }
    .btn.active {
      background: var(--gold-dim);
      border-color: var(--gold);
      color: var(--gold);
    }
    .btn.gold {
      background: var(--gold);
      border-color: var(--gold);
      color: var(--ink-deep);
    }
    .btn.gold:hover { filter: brightness(1.06); }
    .btn.berry {
      background: linear-gradient(135deg, var(--berry), #991c21);
      border-color: rgba(255, 248, 238, 0.28);
      color: var(--paper);
    }
    .btn.sm { padding: 5px 10px; font-size: 11.5px; border-radius: 8px; }

    .segmented {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      background: rgba(6, 22, 14, 0.75);
      padding: 4px;
      border-radius: 11px;
      border: 1px solid rgba(255, 248, 238, 0.12);
    }
    .seg-btn {
      border: none;
      background: transparent;
      color: var(--muted);
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 600;
      padding: 7px 10px;
      border-radius: 8px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .seg-btn.active-nice { background: var(--nice); color: #fff; }
    .seg-btn.active-naughty { background: var(--berry); color: #fff; }
    .seg-btn.active-gold { background: var(--gold); color: var(--ink-deep); }

    /* Switches */
    .toggle-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 13px;
      color: var(--paper);
      cursor: pointer;
    }
    .toggle-row span small {
      color: var(--muted);
      font-size: 11px;
      margin-left: 4px;
    }
    .toggle-row input[type="checkbox"] {
      accent-color: var(--gold);
      width: 16px;
      height: 16px;
      cursor: pointer;
    }

    /* Sliders */
    .slider-group {
      display: flex;
      flex-direction: column;
      gap: 11px;
    }
    .slider-item {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .slider-head {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: var(--muted);
    }
    .slider-head code {
      font-family: var(--font-mono);
      color: var(--gold);
      font-weight: 600;
    }
    input[type="range"] {
      width: 100%;
      accent-color: var(--gold);
      cursor: pointer;
    }

    /* Stage Area */
    .stage-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .face-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .face-chip {
      font-family: var(--font-mono);
      font-size: 11.5px;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: rgba(7, 24, 16, 0.7);
      color: var(--muted);
      cursor: pointer;
    }
    .face-chip.selected {
      border-color: var(--gold);
      background: var(--gold-dim);
      color: var(--gold);
      font-weight: 600;
    }

    .side-by-side {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 18px;
    }
    @media (max-width: 860px) {
      .side-by-side { grid-template-columns: 1fr; }
    }
    .side-by-side.single-col {
      grid-template-columns: minmax(0, 560px);
      justify-content: center;
    }

    .stage-card {
      background: rgba(7, 25, 16, 0.72);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }
    .stage-card-top {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .stage-card-top h3 {
      margin: 0;
      font-size: 13.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--paper);
    }
    .badge {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(242, 193, 78, 0.15);
      color: var(--gold);
      border: 1px solid rgba(242, 193, 78, 0.35);
    }

    .viewport {
      position: relative;
      width: 100%;
      max-width: 470px;
      aspect-ratio: 3 / 4;
      background: #06150e;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid rgba(255, 248, 238, 0.16);
      user-select: none;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
    }
    .viewport.drag-over {
      outline: 3px dashed var(--gold);
      outline-offset: -6px;
    }
    .viewport img.source,
    .viewport video.source {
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
    .sharp-compare-layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      pointer-events: none;
      display: none;
    }
    #handlesCanvas { cursor: grab; z-index: 6; }
    #handlesCanvas:active { cursor: grabbing; }

    .drop-banner {
      position: absolute;
      inset: 0;
      z-index: 10;
      display: none;
      place-items: center;
      background: rgba(7, 29, 19, 0.84);
      color: var(--gold);
      font-weight: 700;
      font-size: 16px;
      pointer-events: none;
    }
    .viewport.drag-over .drop-banner { display: grid; }

    .final-img {
      width: 100%;
      max-width: 470px;
      aspect-ratio: 3 / 4;
      object-fit: contain;
      background: #06150e;
      border-radius: 10px;
      border: 1px solid rgba(255, 248, 238, 0.16);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
    }

    .metrics-bar {
      width: 100%;
      max-width: 470px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--muted);
      background: rgba(5, 18, 12, 0.65);
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid rgba(255, 248, 238, 0.08);
    }

    .compare-controls {
      width: 100%;
      max-width: 470px;
      display: none;
      flex-direction: column;
      gap: 8px;
      background: rgba(14, 48, 32, 0.75);
      border: 1px solid var(--border);
      padding: 10px 12px;
      border-radius: 10px;
    }
    .compare-controls.visible { display: flex; }

    /* Contact Sheet View */
    .sheet-view {
      display: none;
      max-width: 1520px;
      margin: 0 auto;
      padding: 20px 24px 40px;
    }
    .sheet-view.active { display: block; }
    .studio-view.hidden { display: none; }

    .sheet-img {
      width: 100%;
      border-radius: 14px;
      border: 1px solid var(--border);
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
      margin-top: 14px;
      background: #071910;
    }

    .toast {
      position: fixed;
      bottom: 22px;
      right: 24px;
      z-index: 60;
      background: var(--gold);
      color: var(--ink-deep);
      font-weight: 700;
      font-size: 13px;
      padding: 10px 16px;
      border-radius: 999px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
      transition: all 0.2s ease;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="brand-badge">🎅</div>
      <div>
        <h1>ARCUS · X-Mas Photobooth Studio</h1>
        <small>Live Canvas Overlay &amp; Sharp Compositing Workbench</small>
      </div>
    </div>

    <nav class="nav-tabs">
      <button class="nav-tab active" id="tabStudio">Interactive Studio</button>
      <button class="nav-tab" id="tabSheet">Contact Sheet (6 Scenarios)</button>
    </nav>

    <div class="status-pill" id="assetStatus">Assets: ready</div>
  </header>

  <!-- TAB 1: INTERACTIVE STUDIO -->
  <div class="studio-view" id="viewStudio">
    <div class="studio-grid">
      <!-- Left Controls Panel -->
      <aside class="panel">
        <div class="section-title">
          <span>1. Photo Source &amp; Presets</span>
          <input type="file" id="fileInput" accept="image/*" hidden />
          <button class="btn sm gold" id="btnUpload">Upload Photo…</button>
        </div>
        <div class="preset-grid">
          <button class="btn active" data-source="guest">🧑 Sample Guest</button>
          <button class="btn" data-source="webcam">📷 Live Webcam</button>
          <button class="btn" data-source="tilted">↗️ Tilted + Yaw (2)</button>
          <button class="btn" data-source="group">👨‍👩‍👧 Group of 3</button>
          <button class="btn" data-source="top-edge">⬆️ Top-Edge Clip</button>
          <button class="btn" id="btnAddFace">➕ Add Face Rig</button>
        </div>
        <p style="margin:8px 0 0;font-size:11.5px;color:var(--muted);line-height:1.45;">
          Tip: Drag &amp; drop any selfie onto the preview! Drag <b>L</b>/<b>R</b> eyes to tilt/scale, <b>N</b> nose for yaw, or <b>M</b> to move the whole head.
        </p>

        <div class="divider"></div>

        <div class="section-title"><span>2. Verdict &amp; Frame Fit</span></div>
        <div class="segmented" style="margin-bottom:8px;">
          <button class="seg-btn active-nice" id="btnNice">✨ NICE LIST</button>
          <button class="seg-btn" id="btnNaughty">🔥 NAUGHTY LIST</button>
        </div>
        <div class="segmented">
          <button class="seg-btn active-gold" id="btnFitCanvas">Canvas (1200×1600)</button>
          <button class="seg-btn" id="btnFitWindow">Window (1090×1274)</button>
        </div>

        <div class="divider"></div>

        <div class="section-title"><span>3. Overlay Guides &amp; Mirror</span></div>
        <div class="toggle-list">
          <label class="toggle-row">
            <span>Mirror Source <small>(-scale-x-100)</small></span>
            <input type="checkbox" id="chkMirror" />
          </label>
          <label class="toggle-row">
            <span>Draggable Landmark Handles <small>(L / R / N / M)</small></span>
            <input type="checkbox" id="chkHandles" checked />
          </label>
          <label class="toggle-row">
            <span>Frame Window Safe-Zone <small>(1090×1274)</small></span>
            <input type="checkbox" id="chkSafeZone" />
          </label>
        </div>

        <div class="divider"></div>

        <div class="section-title">
          <span>4. Live HAT_CONFIG Tuning</span>
          <button class="btn sm" id="btnReset">Reset</button>
        </div>
        <div class="slider-group">
          <div class="slider-item">
            <div class="slider-head"><span>widthPerEyeDistance</span><code id="valWidth">2.60</code></div>
            <input type="range" id="rngWidth" min="1.6" max="4.0" step="0.05" value="2.6" />
          </div>
          <div class="slider-item">
            <div class="slider-head"><span>brimOffsetPerEyeDistance</span><code id="valBrim">1.15</code></div>
            <input type="range" id="rngBrim" min="0.4" max="2.2" step="0.05" value="1.15" />
          </div>
          <div class="slider-item">
            <div class="slider-head"><span>yawShift</span><code id="valYaw">1.50</code></div>
            <input type="range" id="rngYaw" min="0" max="3.0" step="0.05" value="1.5" />
          </div>
          <div class="slider-item">
            <div class="slider-head"><span>boxWidthToEyeDistance</span><code id="valBoxFloor">0.42</code></div>
            <input type="range" id="rngBoxFloor" min="0" max="0.65" step="0.02" value="0.42" />
          </div>
          <div class="slider-item">
            <div class="slider-head"><span>anchor.y (brim line)</span><code id="valAnchorY">0.86</code></div>
            <input type="range" id="rngAnchorY" min="0.60" max="1.00" step="0.01" value="0.86" />
          </div>
        </div>

        <div style="display:flex;gap:8px;margin-top:14px;">
          <button class="btn" style="flex:1;" id="btnCopyConfig">📋 Copy hat-config.ts</button>
          <button class="btn berry" style="flex:1;" id="btnRenderSharp">⚡ Render Sharp</button>
        </div>
      </aside>

      <!-- Right Stage Panel -->
      <section class="panel">
        <div class="stage-header">
          <div class="face-bar" id="faceChips"></div>
          <div style="display:flex;gap:8px;align-items:center;">
            <div class="segmented" style="width:270px;">
              <button class="seg-btn active-gold" id="btnModeSide">Side-by-Side</button>
              <button class="seg-btn" id="btnModeCompare">Onion-Skin / Wipe</button>
            </div>
          </div>
        </div>

        <div class="side-by-side" id="stageGrid">
          <!-- Card 1: Live Canvas Overlay -->
          <div class="stage-card">
            <div class="stage-card-top">
              <h3 id="leftCardTitle">Live Kiosk Canvas Overlay</h3>
              <span class="badge" id="fpsBadge">60 fps · real drawHatsOverlay</span>
            </div>

            <div class="viewport" id="viewport">
              <img id="sourceImg" class="source" src="/sample.jpg" alt="Source" />
              <video id="webcamVideo" class="source mirrored" playsinline muted style="display:none"></video>
              <canvas id="hatCanvas"></canvas>
              <img id="sharpCompareImg" class="sharp-compare-layer" alt="Sharp compare overlay" />
              <canvas id="handlesCanvas"></canvas>
              <div class="drop-banner">Drop image here to test hats!</div>
            </div>

            <div class="compare-controls" id="compareControls">
              <div class="slider-item">
                <div class="slider-head">
                  <span>Split Wipe (Left: Canvas · Right: Sharp)</span>
                  <code id="valWipe">50%</code>
                </div>
                <input type="range" id="rngWipe" min="0" max="100" step="1" value="50" />
              </div>
              <div class="slider-item">
                <div class="slider-head">
                  <span>Sharp Layer Opacity (Onion-Skin)</span>
                  <code id="valOnion">100%</code>
                </div>
                <input type="range" id="rngOnion" min="0" max="100" step="1" value="100" />
              </div>
            </div>

            <div class="metrics-bar" id="liveMetrics">Loading live overlay…</div>
          </div>

          <!-- Card 2: Sharp Final Render -->
          <div class="stage-card" id="sharpCard">
            <div class="stage-card-top">
              <h3>Sharp Lambda Final (1200×1600)</h3>
              <div style="display:flex;gap:6px;align-items:center;">
                <span class="badge" id="sharpTimeBadge">— ms</span>
                <a class="btn sm gold" id="btnDownloadFinal" download="arcus-xmas-final.jpg">⬇ Save JPEG</a>
              </div>
            </div>

            <img id="finalImg" class="final-img" alt="Sharp composited output" />

            <div class="metrics-bar" id="sharpMetrics">
              Runs real applyHats() + applyFrame() in Node with Sharp
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>

  <!-- TAB 2: CONTACT SHEET GALLERY -->
  <div class="sheet-view" id="viewSheet">
    <div class="panel">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
        <div>
          <h2 style="margin:0;font-family:var(--font-display);font-size:28px;color:var(--paper);">
            6-Scenario Contact Sheet Preview
          </h2>
          <p style="margin:4px 0 0;font-size:13px;color:var(--muted);">
            Renders all 6 showcase cases (Nice, Naughty, Window Fit, Tilted + Yaw, Group of 3, Top-Edge Clip) using your current <code>HAT_CONFIG</code> slider values.
          </p>
        </div>
        <div style="display:flex;gap:10px;">
          <button class="btn gold" id="btnRegenSheet">🔄 Regenerate Contact Sheet</button>
          <a class="btn" id="btnDownloadSheet" download="contact-sheet.jpg">⬇ Download Sheet</a>
        </div>
      </div>

      <img id="sheetImg" class="sheet-img" alt="Contact sheet" />
    </div>
  </div>

  <div class="toast" id="toast">Copied!</div>

  <script type="module">
    import {
      HAT_CONFIG,
      computeDisplayMapping,
      computeHatTransform,
      drawHatsOverlay,
      prepareFaceForDisplay,
    } from '/overlay-bundle.js';

    const sampleFixture = await fetch('/sample-analysis.json').then((r) => r.json());

    // State
    let sourceKey = 'guest'; // 'guest' | 'webcam' | 'custom' | 'tilted' | 'group' | 'top-edge'
    let customDataUrl = null;
    let verdict = 'nice';
    let photoFit = 'canvas';
    let compareMode = false;
    let faces = structuredClone(sampleFixture.faces);
    let selectedFaceIdx = 0;

    const hatImg = new Image();
    hatImg.src = '/hat.png';
    await new Promise((res) => { hatImg.onload = res; });

    const sourceImg = document.getElementById('sourceImg');
    await new Promise((res) => {
      if (sourceImg.complete) res();
      else sourceImg.onload = res;
    });

    const webcamVideo = document.getElementById('webcamVideo');
    const viewportEl = document.getElementById('viewport');
    const hatCanvas = document.getElementById('hatCanvas');
    const handlesCanvas = document.getElementById('handlesCanvas');
    const sharpCompareImg = document.getElementById('sharpCompareImg');
    const hatCtx = hatCanvas.getContext('2d');
    const handlesCtx = handlesCanvas.getContext('2d');

    const chkMirror = document.getElementById('chkMirror');
    const chkHandles = document.getElementById('chkHandles');
    const chkSafeZone = document.getElementById('chkSafeZone');
    const rngWidth = document.getElementById('rngWidth');
    const rngBrim = document.getElementById('rngBrim');
    const rngYaw = document.getElementById('rngYaw');
    const rngBoxFloor = document.getElementById('rngBoxFloor');
    const rngAnchorY = document.getElementById('rngAnchorY');
    const rngWipe = document.getElementById('rngWipe');
    const rngOnion = document.getElementById('rngOnion');

    const finalImg = document.getElementById('finalImg');
    const btnDownloadFinal = document.getElementById('btnDownloadFinal');
    const liveMetrics = document.getElementById('liveMetrics');
    const sharpMetrics = document.getElementById('sharpMetrics');
    const sharpTimeBadge = document.getElementById('sharpTimeBadge');
    const faceChips = document.getElementById('faceChips');

    function showToast(msg) {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.classList.add('show');
      setTimeout(() => t.classList.remove('show'), 2000);
    }

    function currentConfig() {
      const cfg = {
        ...HAT_CONFIG,
        widthPerEyeDistance: Number(rngWidth.value),
        brimOffsetPerEyeDistance: Number(rngBrim.value),
        yawShift: Number(rngYaw.value),
        boxWidthToEyeDistance: Number(rngBoxFloor.value),
        anchor: { x: 0.5, y: Number(rngAnchorY.value) },
      };
      document.getElementById('valWidth').textContent = cfg.widthPerEyeDistance.toFixed(2);
      document.getElementById('valBrim').textContent = cfg.brimOffsetPerEyeDistance.toFixed(2);
      document.getElementById('valYaw').textContent = cfg.yawShift.toFixed(2);
      document.getElementById('valBoxFloor').textContent = cfg.boxWidthToEyeDistance.toFixed(2);
      document.getElementById('valAnchorY').textContent = cfg.anchor.y.toFixed(2);
      return cfg;
    }

    function renderFaceChips() {
      faceChips.innerHTML = '';
      faces.forEach((_, idx) => {
        const chip = document.createElement('button');
        chip.className = 'face-chip' + (idx === selectedFaceIdx ? ' selected' : '');
        chip.textContent = \`Face #\${idx + 1}\`;
        chip.onclick = () => {
          selectedFaceIdx = idx;
          renderFaceChips();
        };
        faceChips.appendChild(chip);
      });
      if (faces.length > 1) {
        const del = document.createElement('button');
        del.className = 'btn sm';
        del.textContent = '✕ Remove Selected';
        del.onclick = () => {
          faces.splice(selectedFaceIdx, 1);
          selectedFaceIdx = Math.max(0, selectedFaceIdx - 1);
          renderFaceChips();
          scheduleSharpRender();
        };
        faceChips.appendChild(del);
      }
    }

    function sourceDimensions() {
      if (sourceKey === 'webcam') {
        return { width: webcamVideo.videoWidth || 1280, height: webcamVideo.videoHeight || 720 };
      }
      return { width: sourceImg.naturalWidth || 1200, height: sourceImg.naturalHeight || 1600 };
    }

    function updateCompareClip() {
      const wipe = Number(rngWipe.value);
      const onion = Number(rngOnion.value);
      document.getElementById('valWipe').textContent = \`\${wipe}%\`;
      document.getElementById('valOnion').textContent = \`\${onion}%\`;
      if (!compareMode) {
        sharpCompareImg.style.display = 'none';
        return;
      }
      sharpCompareImg.style.display = 'block';
      sharpCompareImg.style.opacity = String(onion / 100);
      sharpCompareImg.style.clipPath = \`inset(0 0 0 \${wipe}%)\`;
    }

    rngWipe.addEventListener('input', updateCompareClip);
    rngOnion.addEventListener('input', updateCompareClip);

    // Live 60fps Canvas Render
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

        drawHatsOverlay(
          hatCtx,
          faces,
          hatImg,
          { videoWidth: vw, videoHeight: vh, cssWidth: cw, cssHeight: ch, dpr, mirrored, fit: 'cover' },
          { config: cfg },
        );

        handlesCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        handlesCtx.clearRect(0, 0, cw, ch);

        // Optional Frame Window Safe-Zone overlay (55, 83, 1090, 1274 inside 1200x1600)
        if (chkSafeZone.checked) {
          const sx = cw / 1200;
          const sy = ch / 1600;
          handlesCtx.save();
          handlesCtx.strokeStyle = 'rgba(242, 193, 78, 0.85)';
          handlesCtx.lineWidth = 1.5;
          handlesCtx.setLineDash([6, 5]);
          handlesCtx.strokeRect(55 * sx, 83 * sy, 1090 * sx, 1274 * sy);
          handlesCtx.fillStyle = 'rgba(242, 193, 78, 0.9)';
          handlesCtx.font = '600 10px Outfit, sans-serif';
          handlesCtx.fillText('Frame Window (1090×1274)', 62 * sx, 76 * sy);
          handlesCtx.restore();
        }

        // Split wipe divider line in Compare Mode
        if (compareMode) {
          const wx = (Number(rngWipe.value) / 100) * cw;
          handlesCtx.save();
          handlesCtx.strokeStyle = '#f2c14e';
          handlesCtx.lineWidth = 2;
          handlesCtx.beginPath();
          handlesCtx.moveTo(wx, 0);
          handlesCtx.lineTo(wx, ch);
          handlesCtx.stroke();
          handlesCtx.restore();
        }

        // Selected face telemetry
        const selFace = faces[selectedFaceIdx] || faces[0];
        if (selFace) {
          const dispFace = prepareFaceForDisplay(selFace, mapping);
          const t = computeHatTransform(dispFace, cfg);
          if (t) {
            liveMetrics.innerHTML =
              \`<span>Face #\${selectedFaceIdx + 1}/\${faces.length}</span>\` +
              \`<span>Anchor: (\${t.cx.toFixed(0)}, \${t.cy.toFixed(0)})</span>\` +
              \`<span>Width: \${t.width.toFixed(0)}px</span>\` +
              \`<span>Roll: \${t.rotationDeg.toFixed(1)}°</span>\`;
          }
        }

        // Landmark handles
        if (chkHandles.checked) {
          const toCss = (p) => ({
            x: mapping.offsetX + (mirrored ? vw - p.x : p.x) * mapping.scale,
            y: mapping.offsetY + p.y * mapping.scale,
          });

          faces.forEach((f, idx) => {
            const isSel = idx === selectedFaceIdx;
            const alpha = isSel ? 1 : 0.55;
            const l = toCss(f.leftEye);
            const r = toCss(f.rightEye);
            const n = toCss(f.nose);
            const mid = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };

            handlesCtx.save();
            handlesCtx.globalAlpha = alpha;
            handlesCtx.strokeStyle = isSel ? '#f2c14e' : '#9cb0c3';
            handlesCtx.lineWidth = 1.5;
            handlesCtx.beginPath();
            handlesCtx.moveTo(l.x, l.y);
            handlesCtx.lineTo(r.x, r.y);
            handlesCtx.moveTo(mid.x, mid.y);
            handlesCtx.lineTo(n.x, n.y);
            handlesCtx.stroke();

            const dots = [
              { label: 'L', color: '#00e5ff', p: l, r: 7 },
              { label: 'R', color: '#38ef7d', p: r, r: 7 },
              { label: 'N', color: '#f2c14e', p: n, r: 7 },
              { label: 'M', color: '#ff6b6b', p: mid, r: 6 },
            ];
            for (const d of dots) {
              handlesCtx.beginPath();
              handlesCtx.arc(d.p.x, d.p.y, d.r, 0, Math.PI * 2);
              handlesCtx.fillStyle = d.color;
              handlesCtx.fill();
              handlesCtx.lineWidth = 2;
              handlesCtx.strokeStyle = '#071d13';
              handlesCtx.stroke();
              handlesCtx.fillStyle = '#071d13';
              handlesCtx.font = 'bold 8.5px sans-serif';
              handlesCtx.textAlign = 'center';
              handlesCtx.textBaseline = 'middle';
              handlesCtx.fillText(d.label, d.p.x, d.p.y);
            }
            handlesCtx.restore();
          });
        }
      }
      requestAnimationFrame(renderLive);
    }

    // Pointer dragging for multi-face L / R / N / M (move whole face)
    let dragState = null;

    function pointerToSource(ev) {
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
        cssX,
        cssY,
        mapping,
        vw,
      };
    }

    function syncFaceBoxAndMouth(f) {
      const dx = f.rightEye.x - f.leftEye.x;
      const dy = f.rightEye.y - f.leftEye.y;
      const d = Math.hypot(dx, dy) || 1;
      const mx = (f.leftEye.x + f.rightEye.x) / 2;
      const my = (f.leftEye.y + f.rightEye.y) / 2;
      const downX = -dy / d;
      const downY = dx / d;
      const ex = dx / d;
      const ey = dy / d;
      f.box = { x: mx - d * 1.18, y: my - d * 1.25, width: d * 2.36, height: d * 3.0 };
      f.mouthLeft = { x: mx + downX * d * 0.96 - ex * d * 0.44, y: my + downY * d * 0.96 - ey * d * 0.44 };
      f.mouthRight = { x: mx + downX * d * 0.96 + ex * d * 0.44, y: my + downY * d * 0.96 + ey * d * 0.44 };
    }

    handlesCanvas.addEventListener('pointerdown', (ev) => {
      if (!chkHandles.checked) return;
      const hit = pointerToSource(ev);
      if (!hit) return;
      const m = hit.mapping;
      const mirrored = chkMirror.checked;
      const toCss = (p) => ({
        x: m.offsetX + (mirrored ? hit.vw - p.x : p.x) * m.scale,
        y: m.offsetY + p.y * m.scale,
      });

      let best = null;
      let bestDist = 24;

      faces.forEach((f, fIdx) => {
        const midSrc = {
          x: (f.leftEye.x + f.rightEye.x) / 2,
          y: (f.leftEye.y + f.rightEye.y) / 2,
        };
        const candidates = [
          { key: 'leftEye', p: toCss(f.leftEye) },
          { key: 'rightEye', p: toCss(f.rightEye) },
          { key: 'nose', p: toCss(f.nose) },
          { key: 'move', p: toCss(midSrc) },
        ];
        for (const c of candidates) {
          const dist = Math.hypot(hit.cssX - c.p.x, hit.cssY - c.p.y);
          if (dist < bestDist) {
            bestDist = dist;
            best = { fIdx, key: c.key, startX: hit.x, startY: hit.y, orig: structuredClone(f) };
          }
        }
      });

      if (best) {
        selectedFaceIdx = best.fIdx;
        renderFaceChips();
        dragState = best;
        handlesCanvas.setPointerCapture(ev.pointerId);
      }
    });

    handlesCanvas.addEventListener('pointermove', (ev) => {
      if (!dragState) return;
      const pt = pointerToSource(ev);
      if (!pt) return;
      const f = faces[dragState.fIdx];
      if (dragState.key === 'move') {
        const dx = pt.x - dragState.startX;
        const dy = pt.y - dragState.startY;
        const o = dragState.orig;
        f.leftEye = { x: o.leftEye.x + dx, y: o.leftEye.y + dy };
        f.rightEye = { x: o.rightEye.x + dx, y: o.rightEye.y + dy };
        f.nose = { x: o.nose.x + dx, y: o.nose.y + dy };
      } else {
        f[dragState.key] = { x: pt.x, y: pt.y };
      }
      syncFaceBoxAndMouth(f);
    });

    handlesCanvas.addEventListener('pointerup', () => {
      if (dragState) {
        dragState = null;
        scheduleSharpRender();
      }
    });

    // Debounced Sharp Render
    let renderTimer = null;
    function scheduleSharpRender() {
      clearTimeout(renderTimer);
      renderTimer = setTimeout(() => void renderSharpFinal(), 90);
    }

    async function captureWebcamBase64() {
      const vw = webcamVideo.videoWidth || 1280;
      const vh = webcamVideo.videoHeight || 720;
      const c = document.createElement('canvas');
      c.width = vw;
      c.height = vh;
      c.getContext('2d').drawImage(webcamVideo, 0, 0, vw, vh);
      return c.toDataURL('image/jpeg', 0.92).split(',')[1];
    }

    let currentFinalUrl = null;
    async function renderSharpFinal() {
      sharpTimeBadge.textContent = 'rendering…';
      let customImageBase64;
      if (sourceKey === 'webcam') {
        customImageBase64 = await captureWebcamBase64();
      } else if (sourceKey === 'custom' && customDataUrl) {
        customImageBase64 = customDataUrl.split(',')[1];
      }

      const res = await fetch('/api/render-sharp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceKey,
          customImageBase64,
          mirrored: chkMirror.checked,
          verdict,
          photoFit,
          config: currentConfig(),
          faces,
        }),
      });

      if (!res.ok) {
        sharpTimeBadge.textContent = 'error';
        sharpMetrics.textContent = await res.text();
        return;
      }

      const serverMs = res.headers.get('X-Render-Ms') || '?';
      const blob = await res.blob();
      if (currentFinalUrl) URL.revokeObjectURL(currentFinalUrl);
      currentFinalUrl = URL.createObjectURL(blob);
      finalImg.src = currentFinalUrl;
      sharpCompareImg.src = currentFinalUrl;
      btnDownloadFinal.href = currentFinalUrl;
      sharpTimeBadge.textContent = \`\${serverMs} ms\`;
      sharpMetrics.innerHTML =
        \`<span>1200×1600 JPEG</span>\` +
        \`<span>Verdict: \${verdict.toUpperCase()}</span>\` +
        \`<span>Fit: \${photoFit}</span>\` +
        \`<span>Faces: \${faces.length}</span>\`;
      updateCompareClip();
    }

    // Load Presets & Custom Uploads
    function setActiveSourceButton(key) {
      document.querySelectorAll('[data-source]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-source') === key);
      });
    }

    async function selectSource(key) {
      if (key === 'webcam') {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
            audio: false,
          });
          webcamVideo.srcObject = stream;
          await webcamVideo.play();
          sourceKey = 'webcam';
          sourceImg.style.display = 'none';
          webcamVideo.style.display = 'block';
          chkMirror.checked = true;
          webcamVideo.classList.add('mirrored');
          const vw = webcamVideo.videoWidth || 1280;
          const vh = webcamVideo.videoHeight || 720;
          faces = [{
            box: { x: vw * 0.38, y: vh * 0.25, width: vw * 0.24, height: vh * 0.45 },
            confidence: 1,
            leftEye: { x: vw * 0.44, y: vh * 0.42 },
            rightEye: { x: vw * 0.56, y: vh * 0.42 },
            nose: { x: vw * 0.50, y: vh * 0.52 },
            mouthLeft: { x: vw * 0.45, y: vh * 0.62 },
            mouthRight: { x: vw * 0.55, y: vh * 0.62 },
          }];
          selectedFaceIdx = 0;
          setActiveSourceButton('webcam');
          renderFaceChips();
          scheduleSharpRender();
        } catch (err) {
          showToast('Camera blocked or unavailable');
        }
        return;
      }

      webcamVideo.style.display = 'none';
      sourceImg.style.display = 'block';
      chkMirror.checked = false;
      sourceImg.classList.remove('mirrored');

      if (key === 'guest') {
        sourceKey = 'guest';
        sourceImg.src = '/sample.jpg';
        await new Promise((r) => { if (sourceImg.complete) r(); else sourceImg.onload = r; });
        faces = structuredClone(sampleFixture.faces);
      } else {
        sourceKey = key;
        const meta = await fetch(\`/api/preset-info?name=\${encodeURIComponent(key)}\`).then((r) => r.json());
        sourceImg.src = \`/api/preset-image?name=\${encodeURIComponent(key)}\`;
        await new Promise((r) => { sourceImg.onload = r; });
        faces = meta.faces;
        verdict = meta.verdict;
        updateVerdictButtons();
      }

      selectedFaceIdx = 0;
      setActiveSourceButton(key);
      renderFaceChips();
      scheduleSharpRender();
    }

    document.querySelectorAll('[data-source]').forEach((btn) => {
      btn.addEventListener('click', () => void selectSource(btn.getAttribute('data-source')));
    });

    async function loadCustomFile(file) {
      if (!file || !file.type.startsWith('image/')) return;
      const reader = new FileReader();
      const dataUrl = await new Promise((res) => {
        reader.onload = () => res(reader.result);
        reader.readAsDataURL(file);
      });
      customDataUrl = dataUrl;
      sourceKey = 'custom';
      webcamVideo.style.display = 'none';
      sourceImg.style.display = 'block';
      chkMirror.checked = false;
      sourceImg.classList.remove('mirrored');
      sourceImg.src = dataUrl;
      await new Promise((r) => { sourceImg.onload = r; });

      const w = sourceImg.naturalWidth;
      const h = sourceImg.naturalHeight;
      const d = Math.min(w, h) * 0.14;
      const cx = w * 0.5;
      const cy = h * 0.38;
      const newFace = {
        box: { x: 0, y: 0, width: 0, height: 0 },
        confidence: 1,
        leftEye: { x: cx - d / 2, y: cy },
        rightEye: { x: cx + d / 2, y: cy },
        nose: { x: cx, y: cy + d * 0.52 },
        mouthLeft: { x: cx - d * 0.42, y: cy + d * 0.96 },
        mouthRight: { x: cx + d * 0.42, y: cy + d * 0.96 },
      };
      syncFaceBoxAndMouth(newFace);
      faces = [newFace];
      selectedFaceIdx = 0;
      setActiveSourceButton('');
      renderFaceChips();
      showToast('Loaded custom photo — drag handles onto eyes!');
      scheduleSharpRender();
    }

    const fileInput = document.getElementById('fileInput');
    document.getElementById('btnUpload').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.[0]) void loadCustomFile(fileInput.files[0]);
    });

    viewportEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      viewportEl.classList.add('drag-over');
    });
    viewportEl.addEventListener('dragleave', () => viewportEl.classList.remove('drag-over'));
    viewportEl.addEventListener('drop', (e) => {
      e.preventDefault();
      viewportEl.classList.remove('drag-over');
      if (e.dataTransfer?.files?.[0]) void loadCustomFile(e.dataTransfer.files[0]);
    });

    // Add Face Rig
    document.getElementById('btnAddFace').addEventListener('click', () => {
      const { width: w, height: h } = sourceDimensions();
      const d = Math.min(w, h) * 0.11;
      const offset = (faces.length % 3 - 1) * d * 1.4;
      const cx = w * 0.5 + offset;
      const cy = h * 0.46;
      const f = {
        box: { x: 0, y: 0, width: 0, height: 0 },
        confidence: 1,
        leftEye: { x: cx - d / 2, y: cy },
        rightEye: { x: cx + d / 2, y: cy },
        nose: { x: cx, y: cy + d * 0.52 },
        mouthLeft: { x: 0, y: 0 },
        mouthRight: { x: 0, y: 0 },
      };
      syncFaceBoxAndMouth(f);
      faces.push(f);
      selectedFaceIdx = faces.length - 1;
      renderFaceChips();
      scheduleSharpRender();
    });

    // Verdict & Fit segmented controls
    function updateVerdictButtons() {
      document.getElementById('btnNice').className =
        'seg-btn' + (verdict === 'nice' ? ' active-nice' : '');
      document.getElementById('btnNaughty').className =
        'seg-btn' + (verdict === 'naughty' ? ' active-naughty' : '');
    }
    document.getElementById('btnNice').onclick = () => {
      verdict = 'nice';
      updateVerdictButtons();
      scheduleSharpRender();
    };
    document.getElementById('btnNaughty').onclick = () => {
      verdict = 'naughty';
      updateVerdictButtons();
      scheduleSharpRender();
    };

    document.getElementById('btnFitCanvas').onclick = () => {
      photoFit = 'canvas';
      document.getElementById('btnFitCanvas').className = 'seg-btn active-gold';
      document.getElementById('btnFitWindow').className = 'seg-btn';
      scheduleSharpRender();
    };
    document.getElementById('btnFitWindow').onclick = () => {
      photoFit = 'window';
      document.getElementById('btnFitWindow').className = 'seg-btn active-gold';
      document.getElementById('btnFitCanvas').className = 'seg-btn';
      scheduleSharpRender();
    };

    // Compare Mode Toggle
    const stageGrid = document.getElementById('stageGrid');
    const sharpCard = document.getElementById('sharpCard');
    const compareControls = document.getElementById('compareControls');
    const leftCardTitle = document.getElementById('leftCardTitle');

    document.getElementById('btnModeSide').onclick = () => {
      compareMode = false;
      document.getElementById('btnModeSide').className = 'seg-btn active-gold';
      document.getElementById('btnModeCompare').className = 'seg-btn';
      sharpCard.style.display = 'flex';
      stageGrid.classList.remove('single-col');
      compareControls.classList.remove('visible');
      leftCardTitle.textContent = 'Live Kiosk Canvas Overlay';
      updateCompareClip();
    };
    document.getElementById('btnModeCompare').onclick = () => {
      compareMode = true;
      document.getElementById('btnModeCompare').className = 'seg-btn active-gold';
      document.getElementById('btnModeSide').className = 'seg-btn';
      sharpCard.style.display = 'none';
      stageGrid.classList.add('single-col');
      compareControls.classList.add('visible');
      leftCardTitle.textContent = 'Split / Onion-Skin Compare (Canvas vs Sharp)';
      updateCompareClip();
    };

    chkMirror.addEventListener('change', () => {
      sourceImg.classList.toggle('mirrored', chkMirror.checked);
      webcamVideo.classList.toggle('mirrored', chkMirror.checked);
      scheduleSharpRender();
    });

    for (const el of [rngWidth, rngBrim, rngYaw, rngBoxFloor, rngAnchorY]) {
      el.addEventListener('input', scheduleSharpRender);
    }

    document.getElementById('btnReset').onclick = () => {
      rngWidth.value = String(HAT_CONFIG.widthPerEyeDistance);
      rngBrim.value = String(HAT_CONFIG.brimOffsetPerEyeDistance);
      rngYaw.value = String(HAT_CONFIG.yawShift);
      rngBoxFloor.value = String(HAT_CONFIG.boxWidthToEyeDistance);
      rngAnchorY.value = String(HAT_CONFIG.anchor.y);
      scheduleSharpRender();
      showToast('Reset HAT_CONFIG to defaults');
    };

    document.getElementById('btnCopyConfig').onclick = async () => {
      const cfg = currentConfig();
      const snippet =
\`export const HAT_CONFIG: Readonly<HatConfig> = Object.freeze({
  widthPerEyeDistance: \${cfg.widthPerEyeDistance},
  brimOffsetPerEyeDistance: \${cfg.brimOffsetPerEyeDistance},
  yawShift: \${cfg.yawShift},
  maxYaw: \${cfg.maxYaw},
  boxWidthToEyeDistance: \${cfg.boxWidthToEyeDistance},
  minEyeDistancePx: \${cfg.minEyeDistancePx},
  anchor: Object.freeze({ x: \${cfg.anchor.x}, y: \${cfg.anchor.y} }),
});\`;
      await navigator.clipboard.writeText(snippet);
      showToast('Copied HAT_CONFIG TypeScript snippet!');
    };

    document.getElementById('btnRenderSharp').onclick = () => void renderSharpFinal();

    // Top Navigation Tabs + Live Contact Sheet Generator
    const tabStudio = document.getElementById('tabStudio');
    const tabSheet = document.getElementById('tabSheet');
    const viewStudio = document.getElementById('viewStudio');
    const viewSheet = document.getElementById('viewSheet');
    const sheetImg = document.getElementById('sheetImg');
    const btnDownloadSheet = document.getElementById('btnDownloadSheet');
    let sheetUrl = null;

    async function generateSheet() {
      const btn = document.getElementById('btnRegenSheet');
      btn.textContent = '⏳ Rendering 6 scenarios…';
      const res = await fetch('/api/contact-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: currentConfig() }),
      });
      if (res.ok) {
        const blob = await res.blob();
        if (sheetUrl) URL.revokeObjectURL(sheetUrl);
        sheetUrl = URL.createObjectURL(blob);
        sheetImg.src = sheetUrl;
        btnDownloadSheet.href = sheetUrl;
      }
      btn.textContent = '🔄 Regenerate Contact Sheet';
    }

    tabStudio.onclick = () => {
      tabStudio.classList.add('active');
      tabSheet.classList.remove('active');
      viewStudio.classList.remove('hidden');
      viewSheet.classList.remove('active');
    };
    tabSheet.onclick = () => {
      tabSheet.classList.add('active');
      tabStudio.classList.remove('active');
      viewStudio.classList.add('hidden');
      viewSheet.classList.add('active');
      if (!sheetUrl) void generateSheet();
    };
    document.getElementById('btnRegenSheet').onclick = () => void generateSheet();

    const info = await fetch('/api/status').then((r) => r.json());
    document.getElementById('assetStatus').textContent = info.sourceNote;

    renderFaceChips();
    requestAnimationFrame(renderLive);
    void renderSharpFinal();
  </script>
</body>
</html>
`;

async function main() {
  const samplePhoto = readFileSync(resolve(SERVICE_DIR, 'tests/samples/guest_sample.jpg'));
  const sampleJson = readFileSync(
    resolve(SERVICE_DIR, 'tests/fixtures/analysis/guest_sample.json'),
    'utf8',
  );
  const assets = await resolveLocalComposeAssets();
  const overlayBundle = await buildBrowserOverlayBundle();
  const showcaseCases = await buildDefaultShowcaseCases();

  const presetMap = new Map<string, (typeof showcaseCases)[number]>();
  const byId = (prefix: string) => showcaseCases.find((c) => c.id.startsWith(prefix));
  if (byId('04_')) presetMap.set('tilted', byId('04_')!);
  if (byId('05_')) presetMap.set('group', byId('05_')!);
  if (byId('06_')) presetMap.set('top-edge', byId('06_')!);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HTML_PAGE);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sourceNote: assets.sourceNote,
            outputSize: OUTPUT_SIZE,
            frameWindow: FRAME_WINDOW,
          }),
        );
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
      if (req.method === 'GET' && url.pathname === '/api/preset-info') {
        const name = url.searchParams.get('name') ?? '';
        const preset = presetMap.get(name);
        if (!preset) {
          res.writeHead(404);
          res.end('Unknown preset');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ faces: preset.faces, verdict: preset.verdict }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/preset-image') {
        const name = url.searchParams.get('name') ?? '';
        const preset = presetMap.get(name);
        if (!preset) {
          res.writeHead(404);
          res.end('Unknown preset');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(preset.photoBuffer);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/render-sharp') {
        const t0 = performance.now();
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          sourceKey: string;
          customImageBase64?: string;
          mirrored: boolean;
          verdict: Verdict;
          photoFit: PhotoFit;
          config?: HatConfig;
          faces: Face[];
        };

        let rawPhoto: Buffer = samplePhoto;
        if (body.customImageBase64) {
          rawPhoto = Buffer.from(body.customImageBase64, 'base64');
        } else if (presetMap.has(body.sourceKey)) {
          rawPhoto = presetMap.get(body.sourceKey)!.photoBuffer;
        }

        const oriented = await sharp(rawPhoto).rotate().toBuffer({ resolveWithObject: true });
        let photoBuf: Buffer = oriented.data;
        const width = oriented.info.width;
        let targetFaces = Array.isArray(body.faces) ? body.faces : [];

        if (body.mirrored) {
          photoBuf = await sharp(photoBuf).flop().toBuffer();
          targetFaces = targetFaces.map((f) => mirrorFace(f, width));
        }

        const withHats = await applyHats(photoBuf, targetFaces, assets.hat, {
          config: body.config ?? HAT_CONFIG,
        });
        const framed = await applyFrame(withHats, body.verdict, assets.frames, {
          photoFit: body.photoFit,
        });
        const jpeg = await sharp(framed).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
        const elapsedMs = Math.round(performance.now() - t0);

        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'no-store',
          'X-Render-Ms': String(elapsedMs),
        });
        res.end(jpeg);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/contact-sheet') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          config?: HatConfig;
        };
        const cfg = body.config ?? HAT_CONFIG;

        const sheetItems: Array<{
          label: string;
          verdict: Verdict;
          faceCount: number;
          jpeg: Buffer;
        }> = [];

        for (const item of showcaseCases) {
          const oriented = await sharp(item.photoBuffer)
            .rotate()
            .toBuffer({ resolveWithObject: true });
          const sx =
            item.analysisWidth && item.analysisWidth > 0
              ? oriented.info.width / item.analysisWidth
              : 1;
          const sy =
            item.analysisHeight && item.analysisHeight > 0
              ? oriented.info.height / item.analysisHeight
              : 1;
          const scaledFaces =
            Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4
              ? item.faces.map((f) => scaleFace(f, sx, sy))
              : item.faces;

          const withHats = await applyHats(oriented.data, scaledFaces, assets.hat, {
            config: cfg,
          });
          const framed = await applyFrame(withHats, item.verdict, assets.frames, {
            photoFit: item.photoFit,
          });
          const jpeg = await sharp(framed).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
          sheetItems.push({
            label: item.label,
            verdict: item.verdict,
            faceCount: scaledFaces.length,
            jpeg,
          });
        }

        const sheetJpeg = await renderContactSheet(sheetItems);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        res.end(sheetJpeg);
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
    console.log(`\n🎅 ARCUS · X-Mas Photobooth Studio running at:`);
    console.log(`   http://localhost:${PORT}\n`);
    console.log(`   Loaded assets: ${assets.sourceNote}`);
    console.log(`   Press Ctrl+C to stop.\n`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
