import type { Point } from "@/lib/overlay";
import type { DetectedFace } from "./detect-faces";

function blend(previous: number, current: number, weight: number): number {
  return current + (previous - current) * weight;
}

function blendPoint(previous: Point, current: Point, weight: number): Point {
  return {
    x: blend(previous.x, current.x, weight),
    y: blend(previous.y, current.y, weight),
  };
}

export function smoothFaces(
  previous: readonly DetectedFace[],
  current: readonly DetectedFace[],
): DetectedFace[] {
  if (previous.length !== current.length) return [...current];

  const available = new Set(previous);
  return current.map((face) => {
    const limit = face.box.width * 0.2;
    let match: DetectedFace | undefined;
    let distance = limit;
    for (const candidate of available) {
      const movement = Math.hypot(face.nose.x - candidate.nose.x, face.nose.y - candidate.nose.y);
      if (movement < distance) {
        distance = movement;
        match = candidate;
      }
    }
    if (!match) return face;
    available.delete(match);
    // Give quick movements more weight so the hat catches up promptly.
    const weight = 0.35 * (1 - distance / limit);
    const smoothed: DetectedFace = {
      ...face,
      box: {
        ...blendPoint(match.box, face.box, weight),
        width: blend(match.box.width, face.box.width, weight),
        height: blend(match.box.height, face.box.height, weight),
      },
      leftEye: blendPoint(match.leftEye, face.leftEye, weight),
      rightEye: blendPoint(match.rightEye, face.rightEye, weight),
      nose: blendPoint(match.nose, face.nose, weight),
      mouthLeft: blendPoint(match.mouthLeft, face.mouthLeft, weight),
      mouthRight: blendPoint(match.mouthRight, face.mouthRight, weight),
    };
    if (face.smileScore !== undefined && match.smileScore !== undefined) {
      smoothed.smileScore = blend(match.smileScore, face.smileScore, weight);
    } else if (face.smileScore !== undefined) {
      smoothed.smileScore = face.smileScore;
    } else if (match.smileScore !== undefined) {
      smoothed.smileScore = match.smileScore;
    }
    return smoothed;
  });
}
