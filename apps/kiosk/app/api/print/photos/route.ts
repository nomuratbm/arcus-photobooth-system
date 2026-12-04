import { verifyAdminSession } from "@/lib/auth";
import { listProcessedPhotos, PrintPhotosError } from "@/app/print/_lib/photos";
import type { PrintPhotosResponse } from "@/app/print/_lib/types";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export async function GET() {
  const isAdmin = await verifyAdminSession();
  if (!isAdmin) {
    return Response.json(
      { error: "Authentication required." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const photos = await listProcessedPhotos();
    const payload: PrintPhotosResponse = {
      photos,
      fetchedAt: new Date().toISOString(),
    };
    return Response.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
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
}
