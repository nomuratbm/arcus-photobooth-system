import { GetObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { TerminalInputError, type S3SendClient, type SessionRenderInput } from "../../../shared/lib/index.js";
import { normalizeSessionShot, validateSessionPipelineInput } from "../../process-photo/src/session-pipeline.js";
import { composeSessionPhotos, SESSION_BACKGROUND } from "../../process-photo/src/session-layout.js";
import { applyFrame } from "../../process-photo/src/compose/apply-frame.js";
import { loadFrameAsset } from "../../process-photo/src/compose/assets.js";
import { photoSlotsForFrame } from "../../process-photo/src/compose/slots.js";
import { ComposeError, isComposeError } from "../../process-photo/src/compose/errors.js";

/** Uses the real layout and normalization, but never loads or applies a hat. */
export async function renderStubSession(input: SessionRenderInput, client: S3SendClient): Promise<Buffer> {
  validateSessionPipelineInput(input);
  let frame: Buffer;
  try {
    frame = await loadFrameAsset(input.bucket, input.eventId, input.verdict, async (bucket, key) => {
      const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!response.Body) throw new Error("S3 returned no frame body");
      const bytes = Buffer.isBuffer(response.Body) || response.Body instanceof Uint8Array
        ? Buffer.from(response.Body) : Buffer.from(await response.Body.transformToByteArray());
      if (bytes.length === 0) throw new ComposeError("ASSET_MISSING", "Event frame is empty");
      return bytes;
    });
  } catch (error) {
    if (isComposeError(error) && error.code === "ASSET_MISSING") {
      throw new TerminalInputError("ASSET_MISSING", "The required event frame is missing");
    }
    throw error;
  }
  const images: Buffer[] = [];
  for (const shot of input.shots) {
    images.push((await normalizeSessionShot(shot.image, shot.analysis)).buffer);
  }
  const canvas = await composeSessionPhotos(images as [Buffer, Buffer, Buffer], await photoSlotsForFrame(frame));
  const framed = await applyFrame(canvas, input.verdict, { [input.verdict]: frame }, { photoFit: "canvas" });
  return sharp(framed).flatten({ background: SESSION_BACKGROUND }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}
