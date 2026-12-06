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
  <title>ARCUS X-Mas Edition — Compositing &amp; Overlay Workbench</title>
  <script>
    try {
      const t = localStorage.getItem('arcus-workbench-theme');
      if (t === 'pine' || t === 'snow' || t === 'paper') document.documentElement.setAttribute('data-theme', t);
    } catch {}
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=IBM+Plex+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root,
    :root[data-theme="paper"] {
      color-scheme: light;
      --bg: #F7F3EB;               /* Primary background: warm archival cotton */
      --surface: #EFE9DC;          /* Surface tint: pressed linen */
      --ink: #172B22;              /* High-contrast ink: deep winter spruce */
      --ink-hover: #243F32;
      --ink-muted: #4F6158;
      --accent: #9E2A2B;           /* Single muted accent: classic cranberry wax */
      --accent-hover: #842223;
      --accent-contrast: #F7F3EB;
      --rule: #D8D0C1;
      --drop-bg: rgba(247, 243, 235, 0.92);

      --font-serif: "Fraunces", Georgia, "Times New Roman", serif;
      --font-sans: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, monospace;
    }

    :root[data-theme="pine"] {
      color-scheme: dark;
      --bg: #0C1D15;               /* Primary background: deep balsam forest */
      --surface: #13291F;          /* Surface tint: dark spruce bough */
      --ink: #F2ECE1;              /* High-contrast ink: candlelit parchment */
      --ink-hover: #DFD7C8;
      --ink-muted: #9CB0A5;
      --accent: #B83B3D;           /* Single muted accent: winter holly berry */
      --accent-hover: #A13133;
      --accent-contrast: #F7F3EB;
      --rule: #233F32;
      --drop-bg: rgba(12, 29, 21, 0.92);
    }

    :root[data-theme="snow"] {
      color-scheme: dark;
      --bg: #0F1722;               /* Primary background: snowy winter night */
      --surface: #162130;          /* Surface tint: frosted slate */
      --ink: #EDF2F7;              /* High-contrast ink: fresh snowdrift */
      --ink-hover: #D6E0EB;
      --ink-muted: #97A6B8;
      --accent: #B54448;           /* Single muted accent: muted hearth red */
      --accent-hover: #9D393D;
      --accent-contrast: #F7F3EB;
      --rule: #273548;
      --drop-bg: rgba(15, 23, 34, 0.92);
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100dvh;
      background-color: var(--bg);
      color: var(--ink);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    /* Editorial Masthead */
    header.masthead {
      border-bottom: 1px solid var(--rule);
      background-color: var(--bg);
    }
    .masthead-inner {
      max-width: 1560px;
      margin: 0 auto;
      padding: 20px 32px 0;
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 24px;
    }
    .masthead-title {
      padding-bottom: 18px;
    }
    .eyebrow {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
      margin: 0 0 4px;
    }
    .masthead-title h1 {
      margin: 0;
      font-family: var(--font-serif);
      font-weight: 600;
      font-size: 28px;
      letter-spacing: -0.025em;
      line-height: 1.15;
      color: var(--ink);
    }

    nav.primary-tabs {
      display: flex;
      gap: 28px;
    }
    .tab-link {
      appearance: none;
      border: none;
      background: transparent;
      font-family: var(--font-sans);
      font-size: 13.5px;
      font-weight: 600;
      color: var(--ink-muted);
      padding: 0 0 18px;
      border-bottom: 2px solid transparent;
      cursor: pointer;
      transition: color 160ms ease-out, border-color 160ms ease-out;
    }
    .tab-link:hover {
      color: var(--ink);
    }
    .tab-link.active {
      color: var(--ink);
      border-bottom-color: var(--accent);
    }

    .masthead-right {
      display: flex;
      align-items: center;
      gap: 10px;
      padding-bottom: 14px;
    }
    .display-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--ink-muted);
    }
    .theme-Cluster {
      display: inline-flex;
      border: 1px solid var(--rule);
      background-color: var(--surface);
      border-radius: 3px;
      overflow: hidden;
    }
    .theme-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: none;
      border-right: 1px solid var(--rule);
      background: transparent;
      color: var(--ink-muted);
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 11px;
      cursor: pointer;
      transition: background-color 160ms ease-out, color 160ms ease-out;
    }
    .theme-btn:last-child {
      border-right: none;
    }
    .theme-btn:hover {
      color: var(--ink);
    }
    .theme-btn.active {
      background-color: var(--ink);
      color: var(--bg);
    }
    .theme-swatch {
      width: 9px;
      height: 9px;
      border-radius: 1px;
      border: 1px solid rgba(128, 128, 128, 0.45);
      flex-shrink: 0;
    }

    /* Asymmetric Split Workbench (Left Rail + Inspection Floor) */
    .workbench {
      max-width: 1560px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: 336px minmax(0, 1fr);
      min-height: calc(100dvh - 85px);
    }
    @media (max-width: 1040px) {
      .workbench {
        grid-template-columns: 1fr;
      }
    }

    aside.control-rail {
      border-right: 1px solid var(--rule);
      background-color: var(--surface);
      padding: 28px 28px 40px;
    }
    @media (max-width: 1040px) {
      aside.control-rail {
        border-right: none;
        border-bottom: 1px solid var(--rule);
      }
    }

    .rail-section + .rail-section {
      margin-top: 24px;
      padding-top: 24px;
      border-top: 1px solid var(--rule);
    }
    .rail-heading {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      margin: 0 0 12px;
    }
    .rail-heading h2 {
      margin: 0;
      font-family: var(--font-serif);
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--ink);
    }
    .rail-note {
      margin: 10px 0 0;
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--ink-muted);
      max-width: 62ch;
    }

    /* Consistent 1.5px stroke SVG icons */
    svg.icon {
      width: 15px;
      height: 15px;
      stroke: currentColor;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
      fill: none;
      flex-shrink: 0;
    }

    /* Buttons */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1;
      padding: 9px 13px;
      border: 1px solid var(--rule);
      background-color: var(--bg);
      color: var(--ink);
      border-radius: 3px;
      text-decoration: none;
      cursor: pointer;
      transition: background-color 160ms ease-out, border-color 160ms ease-out, color 160ms ease-out;
    }
    .btn:hover {
      border-color: var(--ink);
    }
    .btn.primary {
      background-color: var(--ink);
      border-color: var(--ink);
      color: var(--bg);
    }
    .btn.primary:hover {
      background-color: var(--ink-hover);
      border-color: var(--ink-hover);
    }
    .btn.accent {
      background-color: var(--accent);
      border-color: var(--accent);
      color: var(--accent-contrast);
    }
    .btn.accent:hover {
      background-color: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn.text-action {
      padding: 4px 8px;
      font-size: 11.5px;
      background: transparent;
    }

    /* Source List */
    .source-list {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .source-btn {
      text-align: left;
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 500;
      padding: 8px 10px;
      border: 1px solid var(--rule);
      background-color: var(--bg);
      color: var(--ink);
      border-radius: 3px;
      cursor: pointer;
      transition: border-color 160ms ease-out, background-color 160ms ease-out;
    }
    .source-btn:hover {
      border-color: var(--ink-muted);
    }
    .source-btn.active {
      background-color: var(--ink);
      border-color: var(--ink);
      color: var(--bg);
      font-weight: 600;
    }

    /* Segmented 1px Toggles */
    .segmented {
      display: grid;
      grid-template-columns: 1fr 1fr;
      border: 1px solid var(--rule);
      background-color: var(--bg);
      border-radius: 3px;
      overflow: hidden;
    }
    .segmented + .segmented {
      margin-top: 8px;
    }
    .seg-option {
      border: none;
      border-right: 1px solid var(--rule);
      background: transparent;
      color: var(--ink-muted);
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 600;
      padding: 8px 10px;
      cursor: pointer;
      transition: background-color 160ms ease-out, color 160ms ease-out;
    }
    .seg-option:last-child {
      border-right: none;
    }
    .seg-option:hover {
      color: var(--ink);
    }
    .seg-option.active-spruce {
      background-color: var(--ink);
      color: var(--bg);
    }
    .seg-option.active-cranberry {
      background-color: var(--accent);
      color: var(--accent-contrast);
    }

    /* Checkboxes */
    .check-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .check-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 13px;
      color: var(--ink);
      cursor: pointer;
    }
    .check-item span small {
      color: var(--ink-muted);
      font-family: var(--font-mono);
      font-size: 11px;
      margin-left: 4px;
    }
    .check-item input[type="checkbox"] {
      accent-color: var(--ink);
      width: 15px;
      height: 15px;
      margin: 0;
      cursor: pointer;
    }

    /* Parameter Sliders */
    .param-list {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .param-row {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .param-label {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 12.5px;
      color: var(--ink);
    }
    .param-label output {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 500;
      color: var(--accent);
      font-variant-numeric: tabular-nums;
    }
    input[type="range"] {
      width: 100%;
      margin: 0;
      accent-color: var(--accent);
      cursor: pointer;
    }

    /* Right Inspection Floor */
    section.inspection-floor {
      padding: 28px 36px 48px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    @media (max-width: 680px) {
      section.inspection-floor {
        padding: 20px;
      }
    }

    .floor-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--rule);
    }
    .rig-selector {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .rig-label {
      font-family: var(--font-mono);
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--ink-muted);
      margin-right: 4px;
    }
    .rig-tab {
      font-family: var(--font-mono);
      font-size: 12px;
      padding: 5px 10px;
      border: 1px solid var(--rule);
      background-color: var(--surface);
      color: var(--ink-muted);
      border-radius: 2px;
      cursor: pointer;
      transition: border-color 160ms ease-out, color 160ms ease-out, background-color 160ms ease-out;
    }
    .rig-tab.selected {
      background-color: var(--ink);
      border-color: var(--ink);
      color: var(--bg);
    }

    /* Two-Up Proof Sheet */
    .proof-spread {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 32px;
      align-items: start;
    }
    @media (max-width: 900px) {
      .proof-spread {
        grid-template-columns: 1fr;
      }
    }
    .proof-spread.single-proof {
      grid-template-columns: minmax(0, 540px);
    }

    figure.proof-column {
      margin: 0;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .proof-caption-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--rule);
    }
    .proof-caption-top h3 {
      margin: 0;
      font-family: var(--font-serif);
      font-size: 17px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--ink);
    }
    .proof-caption-top span {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--ink-muted);
    }

    .viewport {
      position: relative;
      width: 100%;
      aspect-ratio: 3 / 4;
      background-color: var(--surface);
      border: 1px solid var(--rule);
      overflow: hidden;
      user-select: none;
    }
    .viewport.drag-over {
      border-color: var(--accent);
      outline: 2px solid var(--accent);
      outline-offset: -4px;
    }
    .viewport img.source,
    .viewport video.source {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .mirrored {
      transform: scaleX(-1);
    }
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
    #handlesCanvas {
      cursor: grab;
      z-index: 6;
    }
    #handlesCanvas:active {
      cursor: grabbing;
    }

    .drop-overlay {
      position: absolute;
      inset: 0;
      z-index: 10;
      display: none;
      place-items: center;
      background-color: var(--drop-bg);
      color: var(--ink);
      font-family: var(--font-serif);
      font-size: 18px;
      font-weight: 600;
      pointer-events: none;
    }
    .viewport.drag-over .drop-overlay {
      display: grid;
    }

    .final-proof-img {
      width: 100%;
      aspect-ratio: 3 / 4;
      object-fit: contain;
      background-color: var(--surface);
      border: 1px solid var(--rule);
      display: block;
    }

    .compare-drawer {
      display: none;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
      padding: 14px 16px;
      background-color: var(--surface);
      border: 1px solid var(--rule);
    }
    .compare-drawer.visible {
      display: grid;
    }

    /* Editorial Telemetry Table */
    .telemetry-wrap {
      border-top: 1px solid var(--rule);
      padding-top: 18px;
    }
    .telemetry-wrap h4 {
      margin: 0 0 10px;
      font-family: var(--font-mono);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--ink-muted);
    }
    table.telemetry-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    table.telemetry-table th,
    table.telemetry-table td {
      text-align: left;
      padding: 8px 12px;
      border-bottom: 1px solid var(--rule);
    }
    table.telemetry-table th {
      font-weight: 600;
      color: var(--ink-muted);
      font-size: 12px;
      background-color: var(--surface);
    }
    table.telemetry-table td {
      font-family: var(--font-mono);
      font-size: 12.5px;
      color: var(--ink);
    }

    /* Tab 2: Broadsheet Contact Sheet View */
    .sheet-section {
      display: none;
      max-width: 1560px;
      margin: 0 auto;
      padding: 36px 32px 64px;
    }
    .sheet-section.active {
      display: block;
    }
    .workbench.hidden {
      display: none;
    }

    .sheet-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 24px;
      padding-bottom: 24px;
      border-bottom: 1px solid var(--rule);
    }
    .sheet-header h2 {
      margin: 0 0 6px;
      font-family: var(--font-serif);
      font-size: 26px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    .sheet-header p {
      margin: 0;
      color: var(--ink-muted);
      max-width: 65ch;
      font-size: 14px;
    }
    .sheet-proof-img {
      width: 100%;
      margin-top: 28px;
      border: 1px solid var(--rule);
      background-color: var(--surface);
      display: block;
    }

    /* Minimal Status Notice */
    .notice {
      position: fixed;
      bottom: 20px;
      right: 24px;
      z-index: 50;
      background-color: var(--ink);
      color: var(--bg);
      font-family: var(--font-sans);
      font-size: 12.5px;
      font-weight: 600;
      padding: 9px 14px;
      border-radius: 3px;
      opacity: 0;
      transform: translateY(6px);
      pointer-events: none;
      transition: opacity 180ms ease-out, transform 180ms ease-out;
    }
    .notice.show {
      opacity: 1;
      transform: translateY(0);
    }
  </style>
</head>
<body>
  <header class="masthead">
    <div class="masthead-inner">
      <div class="masthead-title">
        <p class="eyebrow">ARCUS Holiday Photobooth · X-Mas Edition</p>
        <h1>Hat Placement &amp; Frame Proofing Desk</h1>
      </div>

      <nav class="primary-tabs" aria-label="View selector">
        <button class="tab-link active" id="tabStudio">Proofing Workbench</button>
        <button class="tab-link" id="tabSheet">Six-Up Contact Sheet</button>
      </nav>

      <div class="masthead-right">
        <span class="display-label">
          <svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 7l5 5"/><path d="M12 12l5 5"/></svg>
          Change display
        </span>
        <div class="theme-Cluster" role="group" aria-label="Change display theme">
          <button class="theme-btn active" data-theme-choice="paper">
            <span class="theme-swatch" style="background:#F7F3EB;"></span>Paper
          </button>
          <button class="theme-btn" data-theme-choice="pine">
            <span class="theme-swatch" style="background:#0C1D15;"></span>Dark Pine
          </button>
          <button class="theme-btn" data-theme-choice="snow">
            <span class="theme-swatch" style="background:#0F1722;"></span>Snowy Night
          </button>
        </div>
      </div>
    </div>
  </header>

  <!-- VIEW 1: ASYMMETRIC SPLIT WORKBENCH -->
  <main class="workbench" id="viewStudio">
    <aside class="control-rail" aria-label="Compositing parameters">
      <!-- 1. Source -->
      <div class="rail-section">
        <div class="rail-heading">
          <h2>Source Photograph</h2>
          <input type="file" id="fileInput" accept="image/*" hidden />
          <button class="btn text-action" id="btnUpload">
            <svg class="icon" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Load file
          </button>
        </div>
        <div class="source-list">
          <button class="source-btn active" data-source="guest">Sample Guest</button>
          <button class="source-btn" data-source="webcam">Live Camera</button>
          <button class="source-btn" data-source="tilted">Tilted &amp; Turned (2)</button>
          <button class="source-btn" data-source="group">Group Portrait (3)</button>
          <button class="source-btn" data-source="top-edge">Top-Edge Crop</button>
          <button class="source-btn" id="btnAddFace">Add Face Rig</button>
        </div>
        <p class="rail-note">
          Drop any JPEG or PNG onto the proof frame. Drag <strong>L</strong> and <strong>R</strong> for eye centers, <strong>N</strong> for nose yaw, or <strong>M</strong> to reposition the entire face.
        </p>
      </div>

      <!-- 2. Frame & Fit -->
      <div class="rail-section">
        <div class="rail-heading">
          <h2>Verdict &amp; Frame Geometry</h2>
        </div>
        <div class="segmented" role="group" aria-label="Verdict list">
          <button class="seg-option active-spruce" id="btnNice">Nice List Frame</button>
          <button class="seg-option" id="btnNaughty">Naughty List Frame</button>
        </div>
        <div class="segmented" role="group" aria-label="Photo fit mode">
          <button class="seg-option active-spruce" id="btnFitCanvas">Full Bleed (1200×3600)</button>
          <button class="seg-option" id="btnFitWindow">Window Inset (1090×1274)</button>
        </div>
      </div>

      <!-- 3. Guides -->
      <div class="rail-section">
        <div class="rail-heading">
          <h2>Inspection Guides</h2>
        </div>
        <div class="check-list">
          <label class="check-item">
            <span>Mirror input <small>-scale-x-100</small></span>
            <input type="checkbox" id="chkMirror" />
          </label>
          <label class="check-item">
            <span>Landmark handles <small>L / R / N / M</small></span>
            <input type="checkbox" id="chkHandles" checked />
          </label>
          <label class="check-item">
            <span>Frame opening boundary <small>1090×1274</small></span>
            <input type="checkbox" id="chkSafeZone" />
          </label>
        </div>
      </div>

      <!-- 4. Hat Placement Constants -->
      <div class="rail-section">
        <div class="rail-heading">
          <h2>Placement Constants</h2>
          <button class="btn text-action" id="btnReset">Reset defaults</button>
        </div>
        <div class="param-list">
          <div class="param-row">
            <div class="param-label">
              <span>Width multiple (eye dist)</span>
              <output id="valWidth">2.60</output>
            </div>
            <input type="range" id="rngWidth" min="1.6" max="4.0" step="0.05" value="2.6" />
          </div>
          <div class="param-row">
            <div class="param-label">
              <span>Forehead brim offset</span>
              <output id="valBrim">1.15</output>
            </div>
            <input type="range" id="rngBrim" min="0.4" max="2.2" step="0.05" value="1.15" />
          </div>
          <div class="param-row">
            <div class="param-label">
              <span>Turned-head yaw shift</span>
              <output id="valYaw">1.50</output>
            </div>
            <input type="range" id="rngYaw" min="0" max="3.0" step="0.05" value="1.5" />
          </div>
          <div class="param-row">
            <div class="param-label">
              <span>Box-to-eye floor ratio</span>
              <output id="valBoxFloor">0.42</output>
            </div>
            <input type="range" id="rngBoxFloor" min="0" max="0.65" step="0.02" value="0.42" />
          </div>
          <div class="param-row">
            <div class="param-label">
              <span>PNG brim anchor Y</span>
              <output id="valAnchorY">0.86</output>
            </div>
            <input type="range" id="rngAnchorY" min="0.60" max="1.00" step="0.01" value="0.86" />
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:18px;">
          <button class="btn" id="btnCopyConfig">
            <svg class="icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            Copy TS Config
          </button>
          <button class="btn accent" id="btnRenderSharp">
            <svg class="icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            Render Proof
          </button>
        </div>
      </div>
    </aside>

    <!-- Right Inspection Floor -->
    <section class="inspection-floor">
      <div class="floor-toolbar">
        <div class="rig-selector" id="faceChips"></div>

        <div style="display:flex;align-items:center;gap:10px;">
          <div class="segmented" style="width:260px;">
            <button class="seg-option active-spruce" id="btnModeSide">Two-Up Proof</button>
            <button class="seg-option" id="btnModeCompare">Split Wipe Compare</button>
          </div>
          <a class="btn primary" id="btnDownloadFinal" download="arcus-xmas-proof.jpg">
            <svg class="icon" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            Export JPEG
          </a>
        </div>
      </div>

      <div class="proof-spread" id="stageGrid">
        <!-- Proof A: Live Browser Canvas -->
        <figure class="proof-column">
          <div class="proof-caption-top">
            <h3 id="leftCardTitle">Kiosk Live Canvas Preview</h3>
            <span>apps/kiosk/lib/overlay</span>
          </div>

          <div class="viewport" id="viewport">
            <img id="sourceImg" class="source" src="/sample.jpg" alt="Guest source photograph" />
            <video id="webcamVideo" class="source mirrored" playsinline muted style="display:none"></video>
            <canvas id="hatCanvas"></canvas>
            <img id="sharpCompareImg" class="sharp-compare-layer" alt="Sharp composited comparison layer" />
            <canvas id="handlesCanvas"></canvas>
            <div class="drop-overlay">Release image to load onto workbench</div>
          </div>

          <div class="compare-drawer" id="compareControls">
            <div class="param-row">
              <div class="param-label">
                <span>Curtain position (Canvas / Sharp)</span>
                <output id="valWipe">50%</output>
              </div>
              <input type="range" id="rngWipe" min="0" max="100" step="1" value="50" />
            </div>
            <div class="param-row">
              <div class="param-label">
                <span>Sharp layer opacity</span>
                <output id="valOnion">100%</output>
              </div>
              <input type="range" id="rngOnion" min="0" max="100" step="1" value="100" />
            </div>
          </div>
        </figure>

        <!-- Proof B: Sharp Final Output -->
        <figure class="proof-column" id="sharpCard">
          <div class="proof-caption-top">
            <h3>Lambda Sharp Final Composite</h3>
            <span id="sharpTimeBadge">1200 × 3600 px</span>
          </div>
          <img id="finalImg" class="final-proof-img" alt="Final 1200x3600 JPEG rendered by Sharp" />
        </figure>
      </div>

      <!-- Clean Tabular Telemetry -->
      <div class="telemetry-wrap">
        <h4>Computed Hat Transform &amp; Output Telemetry</h4>
        <table class="telemetry-table">
          <thead>
            <tr>
              <th>Active Face</th>
              <th>Brim Anchor (px)</th>
              <th>Rendered Hat Width</th>
              <th>Head Roll Angle</th>
              <th>Verdict &amp; Fit</th>
              <th>Sharp Render Time</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td id="tdFace">1 of 1</td>
              <td id="tdAnchor">—</td>
              <td id="tdWidth">—</td>
              <td id="tdRoll">—</td>
              <td id="tdFit">NICE · canvas</td>
              <td id="tdTime">—</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>

  <!-- VIEW 2: BROADSHEET CONTACT SHEET -->
  <section class="sheet-section" id="viewSheet">
    <div class="sheet-header">
      <div>
        <p class="eyebrow">Batch Verification</p>
        <h2>Six-Scenario Proof Sheet</h2>
        <p>
          Runs <code>applyHats</code> and <code>applyFrame</code> across the guest sample photograph and synthetic tilted, turned, multi-person group, and top-edge clipped cases using your active placement constants.
        </p>
      </div>
      <div style="display:flex;gap:10px;">
        <button class="btn accent" id="btnRegenSheet">
          <svg class="icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          Rebuild Proof Sheet
        </button>
        <a class="btn primary" id="btnDownloadSheet" download="contact-sheet.jpg">
          <svg class="icon" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Download Sheet
        </a>
      </div>
    </div>

    <img id="sheetImg" class="sheet-proof-img" alt="Six-up composited contact sheet" />
  </section>

  <div class="notice" id="toast" role="status" aria-live="polite">Saved</div>

  <script type="module">
    import {
      HAT_CONFIG,
      computeDisplayMapping,
      computeHatTransform,
      drawHatsOverlay,
      prepareFaceForDisplay,
    } from '/overlay-bundle.js';

    const sampleFixture = await fetch('/sample-analysis.json').then((r) => r.json());

    let sourceKey = 'guest';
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
    const sharpTimeBadge = document.getElementById('sharpTimeBadge');
    const faceChips = document.getElementById('faceChips');

    const tdFace = document.getElementById('tdFace');
    const tdAnchor = document.getElementById('tdAnchor');
    const tdWidth = document.getElementById('tdWidth');
    const tdRoll = document.getElementById('tdRoll');
    const tdFit = document.getElementById('tdFit');
    const tdTime = document.getElementById('tdTime');

    function showNotice(msg) {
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
      faceChips.innerHTML = '<span class="rig-label">Active Rig</span>';
      faces.forEach((_, idx) => {
        const chip = document.createElement('button');
        chip.className = 'rig-tab' + (idx === selectedFaceIdx ? ' selected' : '');
        chip.textContent = \`Face \${idx + 1}\`;
        chip.onclick = () => {
          selectedFaceIdx = idx;
          renderFaceChips();
        };
        faceChips.appendChild(chip);
      });
      if (faces.length > 1) {
        const del = document.createElement('button');
        del.className = 'btn text-action';
        del.textContent = 'Remove selected';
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

        // Frame Opening Boundary Guide (warm spruce & parchment hairline, no neon)
        if (chkSafeZone.checked) {
          const sx = cw / 1200;
          const sy = ch / 3600;
          handlesCtx.save();
          handlesCtx.strokeStyle = '#F7F3EB';
          handlesCtx.lineWidth = 1.5;
          handlesCtx.setLineDash([5, 4]);
          handlesCtx.strokeRect(55 * sx, 83 * sy, 1090 * sx, 1274 * sy);
          handlesCtx.restore();
        }

        // Split Curtain Rule
        if (compareMode) {
          const wx = (Number(rngWipe.value) / 100) * cw;
          handlesCtx.save();
          handlesCtx.strokeStyle = '#9E2A2B';
          handlesCtx.lineWidth = 1.5;
          handlesCtx.beginPath();
          handlesCtx.moveTo(wx, 0);
          handlesCtx.lineTo(wx, ch);
          handlesCtx.stroke();
          handlesCtx.restore();
        }

        // Telemetry Update
        const selFace = faces[selectedFaceIdx] || faces[0];
        if (selFace) {
          const dispFace = prepareFaceForDisplay(selFace, mapping);
          const t = computeHatTransform(dispFace, cfg);
          tdFace.textContent = \`\${selectedFaceIdx + 1} of \${faces.length}\`;
          tdFit.textContent = \`\${verdict.toUpperCase()} · \${photoFit}\`;
          if (t) {
            tdAnchor.textContent = \`(\${t.cx.toFixed(1)}, \${t.cy.toFixed(1)})\`;
            tdWidth.textContent = \`\${t.width.toFixed(1)} px\`;
            tdRoll.textContent = \`\${t.rotationDeg.toFixed(1)} deg\`;
          }
        }

        // Restrained Archival Landmark Handles (parchment, spruce, muted cranberry — zero neon)
        if (chkHandles.checked) {
          const toCss = (p) => ({
            x: mapping.offsetX + (mirrored ? vw - p.x : p.x) * mapping.scale,
            y: mapping.offsetY + p.y * mapping.scale,
          });

          faces.forEach((f, idx) => {
            const isSel = idx === selectedFaceIdx;
            const l = toCss(f.leftEye);
            const r = toCss(f.rightEye);
            const n = toCss(f.nose);
            const mid = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };

            handlesCtx.save();
            handlesCtx.globalAlpha = isSel ? 0.96 : 0.6;
            handlesCtx.strokeStyle = '#F7F3EB';
            handlesCtx.lineWidth = 1.25;
            handlesCtx.beginPath();
            handlesCtx.moveTo(l.x, l.y);
            handlesCtx.lineTo(r.x, r.y);
            handlesCtx.moveTo(mid.x, mid.y);
            handlesCtx.lineTo(n.x, n.y);
            handlesCtx.stroke();

            const dots = [
              { label: 'L', p: l, r: 7.5, activeFill: '#F7F3EB', activeText: '#172B22' },
              { label: 'R', p: r, r: 7.5, activeFill: '#F7F3EB', activeText: '#172B22' },
              { label: 'N', p: n, r: 7.5, activeFill: '#EFE9DC', activeText: '#172B22' },
              { label: 'M', p: mid, r: 7, activeFill: '#9E2A2B', activeText: '#F7F3EB' },
            ];
            for (const d of dots) {
              handlesCtx.beginPath();
              handlesCtx.arc(d.p.x, d.p.y, d.r, 0, Math.PI * 2);
              handlesCtx.fillStyle = d.activeFill;
              handlesCtx.fill();
              handlesCtx.lineWidth = 1.5;
              handlesCtx.strokeStyle = isSel && d.label === 'M' ? '#F7F3EB' : '#172B22';
              handlesCtx.stroke();
              handlesCtx.fillStyle = d.activeText;
              handlesCtx.font = '600 8.5px "IBM Plex Mono", monospace';
              handlesCtx.textAlign = 'center';
              handlesCtx.textBaseline = 'middle';
              handlesCtx.fillText(d.label, d.p.x, d.p.y + 0.5);
            }
            handlesCtx.restore();
          });
        }
      }
      requestAnimationFrame(renderLive);
    }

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
      sharpTimeBadge.textContent = 'Rendering…';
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
        sharpTimeBadge.textContent = 'Render failed';
        tdTime.textContent = 'Error';
        return;
      }

      const serverMs = res.headers.get('X-Render-Ms') || '?';
      const blob = await res.blob();
      if (currentFinalUrl) URL.revokeObjectURL(currentFinalUrl);
      currentFinalUrl = URL.createObjectURL(blob);
      finalImg.src = currentFinalUrl;
      sharpCompareImg.src = currentFinalUrl;
      btnDownloadFinal.href = currentFinalUrl;
      sharpTimeBadge.textContent = \`1200 × 3600 px · \${serverMs} ms\`;
      tdTime.textContent = \`\${serverMs} ms\`;
      updateCompareClip();
    }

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
        } catch {
          showNotice('Camera access unavailable');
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
      showNotice('Loaded custom image — position L and R on the eyes');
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

    function updateVerdictButtons() {
      document.getElementById('btnNice').className =
        'seg-option' + (verdict === 'nice' ? ' active-spruce' : '');
      document.getElementById('btnNaughty').className =
        'seg-option' + (verdict === 'naughty' ? ' active-cranberry' : '');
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
      document.getElementById('btnFitCanvas').className = 'seg-option active-spruce';
      document.getElementById('btnFitWindow').className = 'seg-option';
      scheduleSharpRender();
    };
    document.getElementById('btnFitWindow').onclick = () => {
      photoFit = 'window';
      document.getElementById('btnFitWindow').className = 'seg-option active-spruce';
      document.getElementById('btnFitCanvas').className = 'seg-option';
      scheduleSharpRender();
    };

    const stageGrid = document.getElementById('stageGrid');
    const sharpCard = document.getElementById('sharpCard');
    const compareControls = document.getElementById('compareControls');
    const leftCardTitle = document.getElementById('leftCardTitle');

    document.getElementById('btnModeSide').onclick = () => {
      compareMode = false;
      document.getElementById('btnModeSide').className = 'seg-option active-spruce';
      document.getElementById('btnModeCompare').className = 'seg-option';
      sharpCard.style.display = 'flex';
      stageGrid.classList.remove('single-proof');
      compareControls.classList.remove('visible');
      leftCardTitle.textContent = 'Kiosk Live Canvas Preview';
      updateCompareClip();
    };
    document.getElementById('btnModeCompare').onclick = () => {
      compareMode = true;
      document.getElementById('btnModeCompare').className = 'seg-option active-spruce';
      document.getElementById('btnModeSide').className = 'seg-option';
      sharpCard.style.display = 'none';
      stageGrid.classList.add('single-proof');
      compareControls.classList.add('visible');
      leftCardTitle.textContent = 'Split Wipe Compare (Canvas vs Sharp)';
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
      showNotice('Restored default placement constants');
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
      showNotice('Copied HAT_CONFIG TypeScript block');
    };

    document.getElementById('btnRenderSharp').onclick = () => void renderSharpFinal();

    const tabStudio = document.getElementById('tabStudio');
    const tabSheet = document.getElementById('tabSheet');
    const viewStudio = document.getElementById('viewStudio');
    const viewSheet = document.getElementById('viewSheet');
    const sheetImg = document.getElementById('sheetImg');
    const btnDownloadSheet = document.getElementById('btnDownloadSheet');
    let sheetUrl = null;

    async function generateSheet() {
      const btn = document.getElementById('btnRegenSheet');
      btn.textContent = 'Rendering proof sheet…';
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
      btn.innerHTML =
        '<svg class="icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> Rebuild Proof Sheet';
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

    // Theme Switcher (Paper / Dark Pine / Snowy Night)
    function applyTheme(theme) {
      const valid = ['paper', 'pine', 'snow'].includes(theme) ? theme : 'paper';
      document.documentElement.setAttribute('data-theme', valid);
      localStorage.setItem('arcus-workbench-theme', valid);
      document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-theme-choice') === valid);
      });
    }
    applyTheme(localStorage.getItem('arcus-workbench-theme') || 'paper');
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.getAttribute('data-theme-choice')));
    });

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
    console.log(`\nARCUS X-Mas Edition — Compositing Workbench`);
    console.log(`  URL:    http://localhost:${PORT}`);
    console.log(`  Assets: ${assets.sourceNote}`);
    console.log(`  Stop:   Ctrl+C\n`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
