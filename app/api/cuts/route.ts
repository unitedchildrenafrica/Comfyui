import type { NextRequest } from "next/server";
import { CutError, allTasks, appendClips, deleteCut, ffmpegAvailable, listCuts, resumeCutWaits, saveCut } from "@/lib/server/cuts";
import { badRequest, errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** GET → alle Schnitte (neueste zuerst), laufende Exporte und ob ffmpeg da ist */
export async function GET() {
  try {
    await resumeCutWaits();
    return Response.json({ cuts: await listCuts(), tasks: allTasks(), ffmpeg: await ffmpegAvailable() });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * POST { id?, name?, clips? }            → Schnitt anlegen (ohne id) bzw. Name/Clips speichern
 * POST { id?, name?, clips, append: true } → Clips hinten anhängen (ohne id: neuer Schnitt)
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { id?: unknown; name?: unknown; clips?: unknown; append?: unknown };
    if (body.append) return Response.json(await appendClips(body));
    return Response.json({ cut: await saveCut(body) });
  } catch (err) {
    if (err instanceof CutError) return badRequest(err.message);
    return errorResponse(err);
  }
}

/** DELETE ?id= → Schnitt löschen (fertige Exporte bleiben in der Galerie) */
export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get("id") ?? "";
    if (!id) return badRequest("id fehlt");
    await deleteCut(id);
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
