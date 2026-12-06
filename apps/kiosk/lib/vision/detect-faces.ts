import { scaleFace, type Face } from "../overlay/hat-math";

const valuesPerFace = 15;

function decodeFaces(rows: Float32Array, scaleX: number, scaleY: number): Face[] {
  if (rows.length % valuesPerFace !== 0) {
    throw new Error("Unexpected YuNet row size");
  }

  const faces: Face[] = [];
  for (let offset = 0; offset < rows.length; offset += valuesPerFace) {
    const [
      x, y, width, height,
      leftEyeX, leftEyeY, rightEyeX, rightEyeY, noseX, noseY,
      mouthLeftX, mouthLeftY, mouthRightX, mouthRightY, confidence,
    ] = rows.subarray(offset, offset + valuesPerFace);
    // YuNet starts with the subject's right eye and right mouth corner,
    // which are on the image left.
    faces.push(scaleFace({
      box: { x, y, width, height },
      confidence,
      leftEye: { x: leftEyeX, y: leftEyeY },
      rightEye: { x: rightEyeX, y: rightEyeY },
      nose: { x: noseX, y: noseY },
      mouthLeft: { x: mouthLeftX, y: mouthLeftY },
      mouthRight: { x: mouthRightX, y: mouthRightY },
    }, scaleX, scaleY));
  }
  return faces;
}

export function createFaceDetector(worker: Worker) {
  type Request = {
    width: number;
    height: number;
    resolve: (faces: Face[]) => void;
    reject: (error: Error) => void;
  };

  const pending = new Map<number, Request>();
  let nextId = 0;
  let disposed = false;

  function receive({ data }: MessageEvent<unknown>) {
    if (typeof data !== "object" || data === null || !("kind" in data) ||
        !("id" in data) || typeof data.id !== "number") return;
    if (data.kind !== "faces" && data.kind !== "detection-error") return;
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);

    if (data.kind === "faces" &&
        "rows" in data && data.rows instanceof Float32Array &&
        "width" in data && typeof data.width === "number" && Number.isInteger(data.width) && data.width > 0 &&
        "height" in data && typeof data.height === "number" && Number.isInteger(data.height) && data.height > 0) {
      try {
        request.resolve(decodeFaces(data.rows, request.width / data.width, request.height / data.height));
        return;
      } catch {
        request.reject(new Error("Invalid YuNet detection result"));
        return;
      }
    }
    request.reject(new Error("Face detection failed"));
  }

  worker.addEventListener("message", receive);

  // The detector owns a submitted ImageBitmap. ImageData remains usable by the caller.
  function detectFaces(frame: ImageData | ImageBitmap): Promise<Face[]> {
    return new Promise((resolve, reject) => {
      const bitmap = frame instanceof ImageBitmap ? frame : undefined;
      if (disposed) {
        bitmap?.close();
        reject(new Error("Face detector is closed"));
        return;
      }
      const id = nextId++;
      pending.set(id, { width: frame.width, height: frame.height, resolve, reject });
      try {
        worker.postMessage({ kind: "detect", id, frame }, bitmap ? [bitmap] : []);
      } catch (error) {
        bitmap?.close();
        pending.delete(id);
        reject(error);
      }
    });
  }

  function dispose() {
    disposed = true;
    worker.removeEventListener("message", receive);
    worker.terminate();
    for (const request of pending.values()) {
      request.reject(new Error("Face detector is closed"));
    }
    pending.clear();
  }

  return { detectFaces, dispose };
}
