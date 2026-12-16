import type { NextRequest } from "next/server";
import { cutHdStates, getCut, resumeCutWaits, taskOf } from "@/lib/server/cuts";
import { badRequest, errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * GET ?id=…&hd=1 → Stand des Exports (task), die fertigen Exporte und – mit hd=1 – je Clip der Stand
 * der HD-Fassung (ready / pending / missing / original).
 */
export async function GET(req: NextRequest) {
  try {
    await resumeCutWaits();
    const id = req.nextUrl.searchParams.get("id") ?? "";
    const cut = await getCut(id);
    if (!cut) return badRequest("Diesen Schnitt gibt es nicht mehr");
    const hd = req.nextUrl.searchParams.get("hd") === "1" ? await cutHdStates(cut) : null;
    return Response.json({
      task: taskOf(id),
      exports: cut.exports,
      updatedAt: cut.updatedAt,
      keys: cut.clips.map((c) => c.key),
      ...(hd ? { hd: hd.states.map((s) => (s.state === "original" ? { state: s.state, reason: s.reason } : { state: s.state })), queueOk: hd.queueOk } : {}),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
