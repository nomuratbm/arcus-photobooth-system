import { useEffect, useState } from "react";

type VisionStatus =
  | { kind: "download"; percent: number }
  | { kind: "initializing" }
  | { kind: "ready" }
  | { kind: "error" };

function readStatus(message: unknown): VisionStatus | undefined {
  if (typeof message !== "object" || message === null || !("kind" in message)) return;
  switch (message.kind) {
    case "download":
      if ("percent" in message && typeof message.percent === "number") {
        return { kind: "download", percent: message.percent };
      }
      return;
    case "initializing":
    case "ready":
    case "error":
      return { kind: message.kind };
  }
}

export function useVisionLoader() {
  const [status, setStatus] = useState<VisionStatus>({ kind: "download", percent: 0 });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let worker: Worker | undefined;
    try {
      worker = new Worker("/vision/loader.js");
      worker.onmessage = (event: MessageEvent<unknown>) => {
        const next = readStatus(event.data);
        if (next) setStatus(next);
        if (next?.kind === "error") worker?.terminate();
      };
      worker.onerror = () => {
        setStatus({ kind: "error" });
        worker?.terminate();
      };
    } catch {
      const timer = window.setTimeout(() => setStatus({ kind: "error" }), 0);
      return () => window.clearTimeout(timer);
    }
    return () => worker?.terminate();
  }, [attempt]);

  function retry() {
    setStatus({ kind: "download", percent: 0 });
    setAttempt((previous) => previous + 1);
  }

  return { status, retry };
}
