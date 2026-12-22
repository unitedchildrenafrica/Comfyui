import type { NextRequest } from "next/server";
import { type H3AnimateSettings, h3aOutSize } from "@/lib/animateH3";
import { AnimateInputError } from "@/lib/server/animate";
import { animateH3Status, checkAnimateH3, submitAnimateH3Job } from "@/lib/server/animateH3";
import { clearNodeInfoCache } from "@/lib/server/comfy";
import { badRequest, errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Status für „Bild animieren“ mit MiniMax H3: fehlende Nodes/Modelle/LoRAs auf dem Video-Pod (?refresh=1 ohne Cache) */
export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.get("refresh")) clearNodeInfoCache();
    return Response.json(await animateH3Status());
  } catch (err) {
    return errorResponse(err);
  }
}

/** { settings } startet den Clip; { settings, check: true } liefert nur Workflow (API-JSON) und Prüfergebnis */
export async function POST(req: NextRequest) {
  try {
    const { settings, check } = (await req.json()) as { settings: H3AnimateSettings; check?: boolean };
    if (!settings || typeof settings !== "object") return badRequest("Ungültige Einstellungen");
    if (check) {
      const r = await checkAnimateH3(settings);
      return Response.json({ workflow: r.workflow, problems: r.problems, prompt: r.settings.fullPrompt, width: r.settings.animate ? h3aOutSize(r.settings.animate).width : r.settings.width, height: r.settings.animate ? h3aOutSize(r.settings.animate).height : r.settings.height });
    }
    const { promptId, seed } = await submitAnimateH3Job(settings);
    return Response.json({ promptId, seed, promptIds: [promptId], seeds: [seed] });
  } catch (err) {
    if (err instanceof AnimateInputError) return badRequest(err.message);
    return errorResponse(err);
  }
}
