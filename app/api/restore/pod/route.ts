import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { serverMode } from "@/lib/server/podLink";
import { PodRestoreError, podFolders, restoreJob, startRestore } from "@/lib/server/podRestore";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/restore/pod          → { server, pods: [{ id, gpu, folders: [{ folder, files, bytes, here }] }], job }
 * GET /api/restore/pod?job=1    → { job } (nur der Fortschritt)
 * POST { pod, folder }          → Ordner vom Pod zurück auf den Server holen (läuft im Hintergrund) → { job }
 */
export async function GET(req: NextRequest) {
  try {
    if (!serverMode()) return Response.json({ server: false, pods: [], job: null });
    if (req.nextUrl.searchParams.get("job")) return Response.json({ job: restoreJob() });
    return Response.json({ server: true, pods: await podFolders(), job: restoreJob() });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!serverMode()) return badRequest("Nur auf dem Server nötig – auf dem Pod liegen die Dateien schon.");
    const body = (await req.json().catch(() => ({}))) as { pod?: unknown; folder?: unknown };
    try {
      return Response.json({ job: await startRestore(String(body.pod ?? ""), String(body.folder ?? "").replace(/^\/+|\/+$/g, "")) });
    } catch (err) {
      if (err instanceof PodRestoreError) return badRequest(err.message);
      throw err;
    }
  } catch (err) {
    return errorResponse(err);
  }
}
