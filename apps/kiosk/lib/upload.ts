import type { PresignRequest, PresignResponse } from "@/lib/contracts";

/** A presign request the endpoint rejected; carries the wire code and status. */
export class PresignError extends Error {
  readonly code?: string;
  readonly status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "PresignError";
    this.code = code;
    this.status = status;
  }
}

/** A conditional PUT rejected because the object already exists (HTTP 412). */
export class UploadConflictError extends Error {
  constructor() {
    super("Upload already exists for this capture.");
    this.name = "UploadConflictError";
  }
}

function readError(payload: unknown, fallback: string): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "message" in payload &&
    typeof payload.message === "string"
  ) {
    return payload.message;
  }
  return fallback;
}

function isPresignResponse(payload: unknown): payload is PresignResponse {
  if (typeof payload !== "object" || payload === null) return false;
  const record = payload as Record<string, unknown>;
  return (
    typeof record.uploadUrl === "string" &&
    typeof record.key === "string" &&
    typeof record.headers === "object" &&
    record.headers !== null
  );
}

/**
 * Requests an upload URL from the deployed presign Lambda, recording this
 * shot's immutable analysis server-side. Returns the signed URL, key, expiry
 * and the exact headers the browser must send on the conditional PUT.
 */
export async function requestPresign(
  presignUrl: string,
  input: PresignRequest,
  signal?: AbortSignal,
): Promise<PresignResponse> {
  const response = await fetch(presignUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const code =
      typeof payload === "object" && payload !== null && "code" in payload &&
      typeof payload.code === "string"
        ? payload.code
        : undefined;
    throw new PresignError(
      readError(payload, "Could not prepare the upload."),
      code,
      response.status,
    );
  }

  if (!isPresignResponse(payload)) {
    throw new PresignError("Could not prepare the upload.");
  }

  return payload;
}

/**
 * Uploads the preserved capture straight to S3, sending every header the
 * presign response returned (Content-Type and the `If-None-Match: *`
 * conditional). A 412 surfaces as {@link UploadConflictError} so the caller
 * can distinguish an already-uploaded retry from a real failure.
 */
export async function uploadJpeg(
  url: string,
  blob: Blob,
  headers: PresignResponse["headers"],
): Promise<void> {
  const response = await fetch(url, { method: "PUT", headers, body: blob });

  if (response.status === 412) {
    throw new UploadConflictError();
  }
  if (!response.ok) {
    throw new Error("Upload failed.");
  }
}
