"use client";

import { useState, type FormEvent } from "react";
import { useVisionLoader } from "@/lib/vision/use-vision-loader";

type ExportResult =
  | { kind: "ready"; filename: string; url: string; faces: number }
  | { kind: "error"; filename: string };

export default function VisionExportPage() {
  const { status, detectFaces, retry } = useVisionLoader();
  const [results, setResults] = useState<ExportResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(0);

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const files = new FormData(event.currentTarget).getAll("photos")
      .filter((file): file is File => file instanceof File && file.size > 0);
    if (!files.length || busy || status.kind !== "ready") return;
    setBusy(true);
    setCompleted(0);
    setResults([]);

    const nextResults: ExportResult[] = [];
    for (const file of files) {
      try {
        const bitmap = await createImageBitmap(file);
        const { width, height } = bitmap;
        let pixels: ImageData;
        try {
          const context = new OffscreenCanvas(width, height).getContext("2d", {
            willReadFrequently: true,
          });
          if (!context) throw new Error("Could not read image pixels");
          context.drawImage(bitmap, 0, 0);
          pixels = context.getImageData(0, 0, width, height);
        } finally {
          bitmap.close();
        }

        const faces = await detectFaces(pixels);
        const json = JSON.stringify({ width, height, faces }, null, 2);
        nextResults.push({
          kind: "ready",
          filename: `${file.name.replace(/\.[^.]+$/, "")}.json`,
          url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
          faces: faces.length,
        });
      } catch {
        nextResults.push({ kind: "error", filename: file.name });
      }
      setCompleted(nextResults.length);
    }
    setResults(nextResults);
    setBusy(false);
  }

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold">Export photo analysis</h1>
      <form onSubmit={analyze} className="flex flex-col items-start gap-3">
        <label htmlFor="photos">Sample photos</label>
        <input id="photos" name="photos" type="file" accept="image/*" multiple required disabled={busy} />
        <button type="submit" disabled={busy || status.kind !== "ready"}
          className="rounded-full bg-amber px-4 py-2 font-semibold text-ink disabled:opacity-50">
          Analyze photos
        </button>
      </form>
      <div role="status">
        {status.kind === "download" && <p>Downloading face detection… {status.percent}%</p>}
        {status.kind === "initializing" && <p>Starting face detection…</p>}
        {status.kind === "error" && <p>Face detection could not load.{" "}
          <button type="button" onClick={retry} className="underline">Retry</button>
        </p>}
        {busy && <p>Processed {completed} photos…</p>}
      </div>
      <ul className="space-y-2">
        {results.map((result, index) => (
          <li key={`${index}-${result.filename}`}>
            {result.kind === "ready"
              ? <><a href={result.url} download={result.filename} className="underline">{result.filename}</a>
                {" "}· {result.faces} {result.faces === 1 ? "face" : "faces"}</>
              : <>Could not analyze {result.filename}.</>}
          </li>
        ))}
      </ul>
    </main>
  );
}
