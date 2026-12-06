import { verifyAdminSession } from "@/lib/auth";
import {
  listProcessedPhotos,
  listRawPhotos,
  PrintPhotosError,
} from "@/app/print/_lib/photos";
import {
  DEV_SAMPLE_PHOTOS,
  DEV_SAMPLE_RAW_PHOTOS,
} from "@/app/print/_lib/dev-samples";
import type { PrintPhotosResponse } from "@/app/print/_lib/types";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

function respond(payload: PrintPhotosResponse) {
  return Response.json(payload, { status: 200, headers: NO_STORE_HEADERS });
}

export async function GET() {
  const isAdmin = await verifyAdminSession();
  if (!isAdmin) {
    return Response.json(
      { error: "Authentication required." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const isDev = process.env.NODE_ENV !== "production";
  const fetchedAt = new Date().toISOString();

  try {
    // listRawPhotos degrades to an empty list, so raw shots can never fail this
    // response; the strip listing keeps its normal error contract.
    const [photos, rawPhotos] = await Promise.all([
      listProcessedPhotos(),
      listRawPhotos(),
    ]);
    return respond({ photos, rawPhotos, fetchedAt });
  } catch (error) {
    if (!isDev) {
      if (error instanceof PrintPhotosError) {
        return Response.json(
          { error: error.message },
          { status: error.status, headers: NO_STORE_HEADERS },
        );
      }
      return Response.json(
        { error: "Could not load processed photos." },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }

    console.warn(
      "[print/photos] storage unavailable; serving bundled sample strips and raw shots (development only).",
      error instanceof Error ? error.message : error,
    );
    return respond({
      photos: DEV_SAMPLE_PHOTOS,
      rawPhotos: DEV_SAMPLE_RAW_PHOTOS,
      fetchedAt,
    });
  }
}
