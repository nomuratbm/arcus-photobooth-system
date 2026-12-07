// Camera-free E2E: drive one real 3-shot session with 4:3 landscape JPEGs.
// WS connect -> 3x presign (960x720 analysis) -> 3x S3 PUT -> wait for the
// processed strip notification. Scratch verification for the 4:3 capture change.
import { randomUUID } from "node:crypto";
import sharp from "sharp";

const WS_BASE = "wss://z1rl3z4d02.execute-api.ap-southeast-1.amazonaws.com/dev/";
const PRESIGN_URL = "https://7o9fn39vpd.execute-api.ap-southeast-1.amazonaws.com/dev/presign";
const CF_BASE = "https://d1pt57twqvbxjt.cloudfront.net";
const EVENT_ID = "default";
const BG_ID = "default";
const FRAME_ID = "default";

const W = 960;
const H = 720;

// Landmark fixture copied from services/presign/test/handler.test.ts (makeFace).
const face = {
  box: { x: 360.12345678901234, y: 262.98765432109876, width: 196.45678901234567, height: 250.65432109876543 },
  confidence: 0.9912345678901234,
  leftEye: { x: 411.1111111111111, y: 374.2222222222222 },
  rightEye: { x: 493.3333333333333, y: 365.4444444444444 },
  nose: { x: 459.5555555555555, y: 416.6666666666667 },
  mouthLeft: { x: 420.7777777777777, y: 456.8888888888889 },
  mouthRight: { x: 507.9999999999999, y: 446.1234567890123 },
};
const analysis = { width: W, height: H, smileRatio: 1.06, faces: [face] };

function sceneSvg(tint) {
  return `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${tint}"/><stop offset="1" stop-color="#101418"/>
    </linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <ellipse cx="458" cy="390" rx="98" ry="125" fill="#e8b48c"/>
    <circle cx="411" cy="374" r="9" fill="#20242a"/><circle cx="493" cy="365" r="9" fill="#20242a"/>
    <path d="M 420 455 Q 464 480 508 446" stroke="#7c2d12" stroke-width="8" fill="none"/>
  </svg>`;
}

async function main() {
  const photoId = randomUUID();
  console.log("photoId:", photoId);

  const jpegs = [];
  for (const tint of ["#1f6f4a", "#6f1f4a", "#1f4a6f"]) {
    jpegs.push(await sharp(Buffer.from(sceneSvg(tint)))
      .flatten({ background: "#000" })
      .jpeg({ quality: 90 })
      .toBuffer());
  }

  const url = new URL(WS_BASE);
  url.searchParams.set("photoId", photoId);
  url.searchParams.set("eventId", EVENT_ID);
  url.searchParams.set("bgId", BG_ID);
  url.searchParams.set("frameId", FRAME_ID);

  const ws = new WebSocket(url.toString());
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("ws open failed")), { once: true });
    setTimeout(() => reject(new Error("ws open timeout")), 15000);
  });
  console.log("ws open");

  const result = new Promise((resolve) => {
    ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      console.log("ws message:", JSON.stringify(msg).slice(0, 300));
      if (msg.key || msg.status === "error") resolve(msg);
    });
  });

  for (let index = 1; index <= 3; index++) {
    const presign = await fetch(PRESIGN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoId, index, eventId: EVENT_ID, analysis }),
    });
    const payload = await presign.json();
    if (!presign.ok) throw new Error(`presign ${index} -> ${presign.status}: ${JSON.stringify(payload)}`);
    console.log(`presign ${index}: 200`);
    const put = await fetch(payload.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
      body: jpegs[index - 1],
    });
    console.log(`put ${index}: ${put.status}`);
    if (!put.ok) throw new Error(`put ${index} failed: ${await put.text()}`);
  }

  const raced = await Promise.race([
    result,
    new Promise((_, rej) => setTimeout(() => rej(new Error("no result in 120s")), 120000)),
  ]);
  console.log("RESULT:", JSON.stringify(raced));
  if (raced.key) console.log("STRIP URL:", `${CF_BASE}/${raced.key}`);
  ws.close();
}

main().catch((err) => { console.error("FAILED:", err.message); process.exitCode = 1; });
