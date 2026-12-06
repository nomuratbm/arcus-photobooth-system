import { isFaceTurned } from "../../../../shared/scoring/turnedFace";
import type { LiveHintCode } from "@/lib/kiosk-copy";
import type { Face } from "@/lib/overlay";

const minimumFaceWidthRatio = 0.15;

export function getLiveHint(faces: readonly Face[], frameWidth: number): LiveHintCode | null {
  const [face] = faces;
  if (!face) return "noFace";
  if (faces.length > 1) return "multipleFaces";
  if (face.box.width < frameWidth * minimumFaceWidthRatio) return "tooFar";
  return isFaceTurned(face) ? "turnedFace" : null;
}
