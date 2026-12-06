import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import {
  scaleFace,
  type Face,
  type Point,
} from '../../../shared/hat-math/index.js';
import {
  applyFrame,
  applyHats,
  FRAME_WINDOW,
  OUTPUT_SIZE,
  type PhotoFit,
  type Verdict,
  type VerdictFrames,
} from '../src/compose/index.js';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SERVICE_DIR = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(SERVICE_DIR, '../..');

interface AnalysisFile {
  width?: number;
  height?: number;
  smileRatio?: number;
  verdict?: Verdict;
  faces?: Face[];
}

export interface HarnessCase {
  id: string;
  label: string;
  photoBuffer: Buffer;
  analysisWidth?: number;
  analysisHeight?: number;
  faces: Face[];
  verdict: Verdict;
  photoFit: PhotoFit;
}

function parseArgs(argv: string[]) {
  const opts: {
    photos?: string;
    analysis?: string;
    assets?: string;
    eventId: string;
    out: string;
    fit: PhotoFit;
  } = {
    eventId: 'default',
    out: resolve(SERVICE_DIR, 'tests/output/compose'),
    fit: 'canvas',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--photos' && next) {
      opts.photos = resolve(next);
      i++;
    } else if (arg === '--analysis' && next) {
      opts.analysis = resolve(next);
      i++;
    } else if (arg === '--assets' && next) {
      opts.assets = resolve(next);
      i++;
    } else if (arg === '--event' && next) {
      opts.eventId = next;
      i++;
    } else if (arg === '--out' && next) {
      opts.out = resolve(next);
      i++;
    } else if (arg === '--fit' && (next === 'canvas' || next === 'window')) {
      opts.fit = next;
      i++;
    }
  }
  return opts;
}

function tryReadGitBlob(gitPath: string): Buffer | null {
  for (const ref of ['origin/feat/tom-print-assets', 'feat/tom-print-assets']) {
    try {
      return execFileSync('git', ['show', `${ref}:${gitPath}`], {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch {
      // ignore and try next fallback
    }
  }
  return null;
}

async function createFallbackFrame(verdict: Verdict): Promise<Buffer> {
  const { width, height } = OUTPUT_SIZE;
  const w = FRAME_WINDOW;
  const bg = verdict === 'nice' ? '#0d3321' : '#4a1015';
  const accent = verdict === 'nice' ? '#d9b45b' : '#ff6b6b';
  const title = verdict === 'nice' ? 'NICE LIST' : 'NAUGHTY LIST';
  const svg = `
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <path fill="${bg}" fill-rule="evenodd"
        d="M0,0 H${width} V${height} H0 Z
           M${w.left},${w.top} V${w.top + w.height} H${w.left + w.width} V${w.top} Z" />
      <rect x="${w.left}" y="${w.top}" width="${w.width}" height="${w.height}" fill="none" stroke="${accent}" stroke-width="4" />
      <text x="${width / 2}" y="52" text-anchor="middle" fill="#f7f2e8" font-family="Georgia, serif" font-size="24" letter-spacing="5">ARCUS · X-MAS EDITION</text>
      <text x="${width / 2}" y="${height - 110}" text-anchor="middle" fill="#ffffff" font-family="Georgia, serif" font-weight="bold" font-size="78" letter-spacing="6">${title}</text>
    </svg>
  `;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function resolveLocalComposeAssets(
  assetsDir = resolve(REPO_ROOT, 'assets'),
  eventId = 'default',
): Promise<{ hat: Buffer; frames: Required<VerdictFrames>; sourceNote: string }> {
  const notes: string[] = [];

  const hatCandidates = [
    join(assetsDir, 'hats/santa.png'),
    resolve(REPO_ROOT, 'apps/kiosk/public/hats/santa.png'),
  ];
  let hat: Buffer | null = null;
  for (const p of hatCandidates) {
    if (existsSync(p)) {
      hat = readFileSync(p);
      notes.push(`hat=${basename(p)}`);
      break;
    }
  }
  if (!hat) {
    hat = tryReadGitBlob('assets/hats/santa.png');
    if (hat) notes.push('hat=git:tom-print-assets');
  }
  if (!hat) {
    throw new Error('Could not find santa.png in assets/ or apps/kiosk/public/hats/.');
  }

  const loadFrame = async (verdict: Verdict): Promise<Buffer> => {
    const diskPath = join(assetsDir, 'frames', eventId, `${verdict}.png`);
    if (existsSync(diskPath)) {
      notes.push(`${verdict}=disk`);
      return readFileSync(diskPath);
    }
    const fromGit = tryReadGitBlob(`assets/frames/${eventId}/${verdict}.png`);
    if (fromGit) {
      notes.push(`${verdict}=git:tom-print-assets`);
      return fromGit;
    }
    notes.push(`${verdict}=fallback-svg`);
    return createFallbackFrame(verdict);
  };

  const [nice, naughty] = await Promise.all([loadFrame('nice'), loadFrame('naughty')]);
  return { hat, frames: { nice, naughty }, sourceNote: notes.join(', ') };
}

function makeIllustratedFace(
  cx: number,
  cy: number,
  eyeDist: number,
  rollDeg: number,
  yawNorm = 0,
): { face: Face; svg: string } {
  const rad = (rollDeg * Math.PI) / 180;
  const ex = Math.cos(rad);
  const ey = Math.sin(rad);
  const downX = -ey;
  const downY = ex;

  const leftEye: Point = { x: cx - (ex * eyeDist) / 2, y: cy - (ey * eyeDist) / 2 };
  const rightEye: Point = { x: cx + (ex * eyeDist) / 2, y: cy + (ey * eyeDist) / 2 };
  const nose: Point = {
    x: cx + downX * eyeDist * 0.52 + ex * yawNorm * eyeDist,
    y: cy + downY * eyeDist * 0.52 + ey * yawNorm * eyeDist,
  };
  const mouthLeft: Point = {
    x: cx + downX * eyeDist * 0.98 - ex * eyeDist * 0.45,
    y: cy + downY * eyeDist * 0.98 - ey * eyeDist * 0.45,
  };
  const mouthRight: Point = {
    x: cx + downX * eyeDist * 0.98 + ex * eyeDist * 0.45,
    y: cy + downY * eyeDist * 0.98 + ey * eyeDist * 0.45,
  };

  const bw = eyeDist * 2.35;
  const bh = eyeDist * 3.0;
  const face: Face = {
    box: { x: cx - bw / 2, y: cy - bh * 0.44, width: bw, height: bh },
    confidence: 0.98,
    leftEye,
    rightEye,
    nose,
    mouthLeft,
    mouthRight,
  };

  // Draw a friendly stylized head silhouette + eyes + smile so hat alignment is obvious at a glance
  const headRx = eyeDist * 1.12;
  const headRy = eyeDist * 1.42;
  const headCy = cy + eyeDist * 0.22;
  const svg = `
    <g transform="rotate(${rollDeg} ${cx} ${cy})">
      <ellipse cx="${cx}" cy="${headCy - eyeDist * 0.22}" rx="${headRx * 1.12}" ry="${headRy * 1.05}" fill="#3b2618" />
      <ellipse cx="${cx}" cy="${headCy}" rx="${headRx}" ry="${headRy}" fill="#f2c6a0" stroke="#c9966f" stroke-width="3" />
    </g>
    <circle cx="${leftEye.x}" cy="${leftEye.y}" r="${Math.max(4, eyeDist * 0.08)}" fill="#1f1f1f" />
    <circle cx="${rightEye.x}" cy="${rightEye.y}" r="${Math.max(4, eyeDist * 0.08)}" fill="#1f1f1f" />
    <circle cx="${nose.x}" cy="${nose.y}" r="${Math.max(3, eyeDist * 0.06)}" fill="#d99b72" />
    <line x1="${mouthLeft.x}" y1="${mouthLeft.y}" x2="${mouthRight.x}" y2="${mouthRight.y}" stroke="#a63a3a" stroke-width="${Math.max(4, eyeDist * 0.08)}" stroke-linecap="round" />
  `;

  return { face, svg };
}

export async function buildDefaultShowcaseCases(): Promise<HarnessCase[]> {
  const samplePhotoPath = resolve(SERVICE_DIR, 'tests/samples/guest_sample.jpg');
  const sampleJsonPath = resolve(SERVICE_DIR, 'tests/fixtures/analysis/guest_sample.json');
  const samplePhoto = readFileSync(samplePhotoPath);
  const sampleAnalysis = JSON.parse(readFileSync(sampleJsonPath, 'utf8')) as AnalysisFile;
  const sampleFaces = sampleAnalysis.faces ?? [];

  // Solid matte studio paper backdrops for synthetic pose cards
  const makeStudioCard = async (innerSvg: string, bg = '#E6DFD1') => {
    const svg = `
      <svg width="1200" height="1600" viewBox="0 0 1200 1600" xmlns="http://www.w3.org/2000/svg">
        <rect width="1200" height="1600" fill="${bg}" />
        ${innerSvg}
      </svg>
    `;
    return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
  };

  const tiltLeft = makeIllustratedFace(370, 720, 105, -20, -0.22);
  const tiltRight = makeIllustratedFace(830, 740, 105, 22, 0.24);
  const tiltedCard = await makeStudioCard(`${tiltLeft.svg}${tiltRight.svg}`, '#E6DFD1');

  const g1 = makeIllustratedFace(300, 830, 82, -6, 0);
  const g2 = makeIllustratedFace(600, 720, 96, 4, 0);
  const g3 = makeIllustratedFace(900, 860, 68, 9, -0.1);
  const groupCard = await makeStudioCard(`${g1.svg}${g2.svg}${g3.svg}`, '#DCE3DC');

  const edgeTop = makeIllustratedFace(600, 250, 125, 0, 0);
  const lowerFriend = makeIllustratedFace(600, 930, 110, -8, 0.15);
  const edgeCard = await makeStudioCard(`${edgeTop.svg}${lowerFriend.svg}`, '#E8DED8');

  return [
    {
      id: '01_guest_nice_canvas',
      label: 'guest_sample · NICE (canvas)',
      photoBuffer: samplePhoto,
      analysisWidth: sampleAnalysis.width,
      analysisHeight: sampleAnalysis.height,
      faces: sampleFaces,
      verdict: 'nice',
      photoFit: 'canvas',
    },
    {
      id: '02_guest_naughty_canvas',
      label: 'guest_sample · NAUGHTY (canvas)',
      photoBuffer: samplePhoto,
      analysisWidth: sampleAnalysis.width,
      analysisHeight: sampleAnalysis.height,
      faces: sampleFaces,
      verdict: 'naughty',
      photoFit: 'canvas',
    },
    {
      id: '03_guest_nice_window',
      label: 'guest_sample · NICE (window)',
      photoBuffer: samplePhoto,
      analysisWidth: sampleAnalysis.width,
      analysisHeight: sampleAnalysis.height,
      faces: sampleFaces,
      verdict: 'nice',
      photoFit: 'window',
    },
    {
      id: '04_tilted_and_turned',
      label: 'tilted (-20°/+22°) + yaw',
      photoBuffer: tiltedCard,
      analysisWidth: 1200,
      analysisHeight: 1600,
      faces: [tiltLeft.face, tiltRight.face],
      verdict: 'nice',
      photoFit: 'canvas',
    },
    {
      id: '05_group_three_faces',
      label: 'group (3 faces, varied sizes)',
      photoBuffer: groupCard,
      analysisWidth: 1200,
      analysisHeight: 1600,
      faces: [g1.face, g2.face, g3.face],
      verdict: 'nice',
      photoFit: 'canvas',
    },
    {
      id: '06_top_edge_clipped',
      label: 'top-edge clip + frame overlap',
      photoBuffer: edgeCard,
      analysisWidth: 1200,
      analysisHeight: 1600,
      faces: [edgeTop.face, lowerFriend.face],
      verdict: 'naughty',
      photoFit: 'canvas',
    },
  ];
}

function inferVerdict(stem: string, parsed: AnalysisFile): Verdict {
  if (parsed.verdict === 'nice' || parsed.verdict === 'naughty') return parsed.verdict;
  const lower = stem.toLowerCase();
  if (lower.includes('naughty') || lower.includes('neutral')) return 'naughty';
  if (lower.includes('nice') || lower.includes('smile')) return 'nice';
  if (typeof parsed.smileRatio === 'number') return parsed.smileRatio >= 0.9 ? 'nice' : 'naughty';
  return 'nice';
}

function loadDirectoryCases(photosDir: string, analysisDir: string, fit: PhotoFit): HarnessCase[] {
  const files = readdirSync(photosDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort();

  const cases: HarnessCase[] = [];
  for (const file of files) {
    const stem = basename(file, extname(file));
    const jsonPath = join(analysisDir, `${stem}.json`);
    if (!existsSync(jsonPath)) {
      console.warn(`[Harness] Skipping ${file}: no matching ${jsonPath}`);
      continue;
    }
    const raw = JSON.parse(readFileSync(jsonPath, 'utf8')) as AnalysisFile | Face[];
    const parsed: AnalysisFile = Array.isArray(raw) ? { faces: raw } : raw;
    const faces = parsed.faces ?? [];
    const verdict = inferVerdict(stem, parsed);

    cases.push({
      id: stem,
      label: `${stem} · ${verdict.toUpperCase()}`,
      photoBuffer: readFileSync(join(photosDir, file)),
      analysisWidth: parsed.width,
      analysisHeight: parsed.height,
      faces,
      verdict,
      photoFit: fit,
    });
  }
  return cases;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function renderContactSheet(
  items: Array<{ label: string; verdict: Verdict; faceCount: number; jpeg: Buffer }>,
): Promise<Buffer> {
  const cols = Math.min(3, Math.max(1, items.length));
  const rows = Math.ceil(items.length / cols);
  const thumbW = 420;
  const thumbH = 560;
  const captionH = 68;
  const pad = 28;
  const headerH = 84;

  const sheetW = pad + cols * (thumbW + pad);
  const sheetH = headerH + pad + rows * (thumbH + captionH + pad);

  const composites: OverlayOptions[] = [];

  const headerSvg = `
    <svg width="${sheetW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">
      <line x1="${pad}" y1="${headerH - 8}" x2="${sheetW - pad}" y2="${headerH - 8}" stroke="#D8D0C1" stroke-width="1" />
      <text x="${pad}" y="48" fill="#172B22" font-family="Georgia, 'Times New Roman', serif" font-weight="bold" font-size="28" letter-spacing="-0.4">
        ARCUS X-Mas Edition — Hat &amp; Frame Proof Sheet (${items.length} renders)
      </text>
    </svg>
  `;
  composites.push({ input: Buffer.from(headerSvg), left: 0, top: 0 });

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (thumbW + pad);
    const y = headerH + pad + row * (thumbH + captionH + pad);

    const thumb = await sharp(item.jpeg).resize(thumbW, thumbH, { fit: 'cover' }).png().toBuffer();
    composites.push({ input: thumb, left: x, top: y });

    const badgeFill = item.verdict === 'nice' ? '#172B22' : '#9E2A2B';
    const captionSvg = `
      <svg width="${thumbW}" height="${captionH}" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.5" y="0.5" width="${thumbW - 1}" height="${captionH - 1}" fill="#EFE9DC" stroke="#D8D0C1" stroke-width="1" />
        <text x="14" y="27" fill="#172B22" font-family="'Helvetica Neue', Helvetica, Arial, sans-serif" font-weight="600" font-size="15">
          ${escapeXml(item.label)}
        </text>
        <text x="14" y="49" fill="#4F6158" font-family="'Helvetica Neue', Helvetica, Arial, sans-serif" font-size="13">
          Detected faces: ${item.faceCount}
        </text>
        <rect x="${thumbW - 104}" y="19" width="90" height="28" rx="2" fill="${badgeFill}" />
        <text x="${thumbW - 59}" y="37" text-anchor="middle" fill="#F7F3EB" font-family="'Helvetica Neue', Helvetica, Arial, sans-serif" font-weight="bold" font-size="11" letter-spacing="1">
          ${item.verdict.toUpperCase()}
        </text>
      </svg>
    `;
    composites.push({ input: Buffer.from(captionSvg), left: x, top: y + thumbH + 8 });
  }

  return sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: { r: 247, g: 243, b: 235 },
    },
  })
    .composite(composites)
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.out, { recursive: true });

  const assets = await resolveLocalComposeAssets(opts.assets, opts.eventId);
  console.log(`[Harness] Loaded assets (${assets.sourceNote})`);

  const cases =
    opts.photos && opts.analysis
      ? loadDirectoryCases(opts.photos, opts.analysis, opts.fit)
      : await buildDefaultShowcaseCases();

  if (cases.length === 0) {
    throw new Error('No photos matched for harness run.');
  }

  const sheetItems: Array<{ label: string; verdict: Verdict; faceCount: number; jpeg: Buffer }> = [];

  for (const item of cases) {
    const oriented = await sharp(item.photoBuffer).rotate().toBuffer({ resolveWithObject: true });
    const actualW = oriented.info.width;
    const actualH = oriented.info.height;

    const sx = item.analysisWidth && item.analysisWidth > 0 ? actualW / item.analysisWidth : 1;
    const sy = item.analysisHeight && item.analysisHeight > 0 ? actualH / item.analysisHeight : 1;
    const scaledFaces =
      Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4
        ? item.faces.map((f) => scaleFace(f, sx, sy))
        : item.faces;

    const withHats = await applyHats(oriented.data, scaledFaces, assets.hat, {
      onSkip: (idx, reason) => console.warn(`  [skip] ${item.id} face #${idx}: ${reason}`),
    });
    const framed = await applyFrame(withHats, item.verdict, assets.frames, {
      photoFit: item.photoFit,
    });
    const finalJpeg = await sharp(framed).jpeg({ quality: 92, mozjpeg: true }).toBuffer();

    const outPath = join(opts.out, `${item.id}.jpg`);
    writeFileSync(outPath, finalJpeg);
    console.log(`[Harness] Wrote ${outPath} (${scaledFaces.length} face(s), ${item.verdict})`);

    sheetItems.push({
      label: item.label,
      verdict: item.verdict,
      faceCount: scaledFaces.length,
      jpeg: finalJpeg,
    });
  }

  const sheet = await renderContactSheet(sheetItems);
  const sheetPath = join(opts.out, 'contact-sheet.jpg');
  writeFileSync(sheetPath, sheet);
  console.log(`\n[Harness] Contact sheet ready: ${sheetPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[Harness] Failed:', err);
    process.exitCode = 1;
  });
}
