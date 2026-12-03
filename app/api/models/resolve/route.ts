import type { NextRequest } from "next/server";
import { badRequest } from "@/lib/server/http";
import { resolveLink } from "@/lib/server/downloads";
import { findLoraFiles, type LoraWanted } from "@/lib/server/loraFinder";
import { forwardToPodApp } from "@/lib/server/podForward";
import { serverMode } from "@/lib/server/podLink";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (serverMode()) return forwardToPodApp(req, "/api/models/resolve");
  const { url, versionId, find } = (await req.json().catch(() => ({}))) as { url?: string; versionId?: number; find?: LoraWanted[] };
  // LoRA-Dateien aus Vorlagen suchen (Link darf fehlen, dann nur Civitai-Suche)
  if (Array.isArray(find)) {
    const wanted = find
      .filter((w) => w && typeof w.name === "string" && (w.side === "high" || w.side === "low"))
      .slice(0, 40);
    return Response.json({ found: await findLoraFiles(url || undefined, wanted) });
  }
  if (!url) return badRequest("Link fehlt");
  try {
    return Response.json(await resolveLink(url, versionId));
  } catch (err) {
    return badRequest(err instanceof Error ? err.message : String(err));
  }
}
