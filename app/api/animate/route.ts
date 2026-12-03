import type { NextRequest } from "next/server";
import type { AnimateSettings } from "@/lib/animate";
import { AnimateInputError, animateStatus, submitAnimateJob } from "@/lib/server/animate";
import { clearNodeInfoCache } from "@/lib/server/comfy";
import { badRequest, errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Status: fehlende Nodes/Modelle auf dem Video-Pod und vorhandene LoRAs (?refresh=1 ohne Cache) */
export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.get("refresh")) clearNodeInfoCache();
    return Response.json(await animateStatus());
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { settings } = (await req.json()) as { settings: AnimateSettings };
    if (!settings || typeof settings !== "object") return badRequest("Ungültige Einstellungen");
    const { promptId, seed } = await submitAnimateJob(settings);
    return Response.json({ promptId, seed, promptIds: [promptId], seeds: [seed] });
  } catch (err) {
    if (err instanceof AnimateInputError) return badRequest(err.message);
    return errorResponse(err);
  }
}
