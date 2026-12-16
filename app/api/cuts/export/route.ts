import type { NextRequest } from "next/server";
import { CutError, cancelExport, startExport } from "@/lib/server/cuts";
import { badRequest, errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * POST { id, hd?: boolean, wait?: boolean, parts?: boolean } → Schnitt im Hintergrund zusammensetzen.
 * hd: aus den HD-Fassungen der Clips; wait: erst warten, bis alle HD-Fassungen vom Pod da sind;
 * parts: kein ganzes Video, sondern jeden Clip (gekürzt wie im Schnitt) als eigene Datei.
 * Der Stand kommt über GET /api/cuts/status?id=…
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { id?: unknown; hd?: unknown; wait?: unknown; parts?: unknown };
    if (typeof body.id !== "string") return badRequest("id fehlt");
    return Response.json({ task: await startExport(body.id, { hd: !!body.hd, wait: !!body.wait, parts: !!body.parts }) });
  } catch (err) {
    if (err instanceof CutError) return badRequest(err.message);
    return errorResponse(err);
  }
}

/** DELETE ?id= → laufenden Export (oder das Warten auf HD) abbrechen */
export async function DELETE(req: NextRequest) {
  try {
    return Response.json({ cancelled: cancelExport(req.nextUrl.searchParams.get("id") ?? "") });
  } catch (err) {
    return errorResponse(err);
  }
}
