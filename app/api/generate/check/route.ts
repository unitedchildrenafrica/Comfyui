import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { spreadCheck } from "@/lib/server/submit";
import type { H3Settings, ImageSettings } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * POST { kind: "image" | "video", settings } → { pods: [{ id, ok, reason?, waiting }] }
 * „Auf beide Pods verteilen“: zeigt vor dem Start, welcher Pod den Batch annehmen kann (Modelle und
 * LoRAs vorhanden, Pod erreichbar) und wie voll seine Warteschlange ist. Reiht nichts ein.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { kind?: string; settings?: ImageSettings | H3Settings };
    if ((body.kind !== "image" && body.kind !== "video") || !body.settings) return badRequest("Ungültige Anfrage");
    return Response.json({ pods: await spreadCheck(body.kind, body.settings) });
  } catch (err) {
    return errorResponse(err);
  }
}
