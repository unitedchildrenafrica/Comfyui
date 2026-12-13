import type { NextRequest } from "next/server";
import { HD_UPSCALER, cleanHdMethod, cleanHdShort, hdPlan, hdPods } from "@/lib/hd";
import { getQueue } from "@/lib/server/history";
import { badRequest, errorResponse } from "@/lib/server/http";
import { getOnlinePods, getPod, podOnline, podRoles, serverMode, withPod } from "@/lib/server/podLink";
import { getJobs } from "@/lib/server/store";
import { hdUpscaleHere, submitHdJobs } from "@/lib/server/submit";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST { promptIds: string[], shortSide?: number, method?: "upscale" | "direct", podId?: string, dryRun?: boolean }
 * „In HD neu erstellen“ (lib/hd.ts): die gewählten H3-Clips mit gleichem Seed und gleichen Einstellungen
 * noch einmal einreihen, Ausgabe in HD (kurze Kante = shortSide, Standard 1088 = 1080p) nach „hd/…“.
 * dryRun: nur der Plan – je Clip alte/neue Größe bzw. Grund fürs Auslassen, dazu die Pods zur Auswahl
 * und ob sie hochskalieren können (upscale: null = Node fehlt, undefined = Pod antwortet nicht).
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { promptIds?: unknown; shortSide?: unknown; method?: unknown; podId?: unknown; dryRun?: unknown };
    const ids = Array.isArray(body.promptIds) ? [...new Set(body.promptIds.filter((k): k is string => typeof k === "string"))].slice(0, 500) : [];
    if (!ids.length) return badRequest("Keine Clips gewählt");
    const shortSide = cleanHdShort(body.shortSide);
    const jobs = await getJobs(ids);
    const server = serverMode();
    const { pods, preferred, imageOnly } = server ? hdPods(getOnlinePods(), podRoles()) : { pods: [], preferred: null, imageOnly: [] };

    if (body.dryRun) {
      // Wartende Jobs je Pod, damit man sieht, wo Platz ist
      const waiting: Record<string, number> = {};
      if (server && pods.length) {
        try {
          const q = await getQueue();
          for (const e of [...q.running, ...q.pending]) if (e.podId) waiting[e.podId] = (waiting[e.podId] ?? 0) + 1;
        } catch {}
      }
      const upscaleOf = (id: string | null) => (id === null ? hdUpscaleHere() : withPod(id, hdUpscaleHere)).catch(() => undefined);
      return Response.json({
        shortSide,
        clips: hdPlan(ids, jobs, shortSide),
        server,
        pods: await Promise.all(pods.map(async (p) => ({ ...p, waiting: waiting[p.id] ?? 0, upscale: await upscaleOf(p.id) }))),
        preferred,
        imageOnly,
        // Pod-Modus: das eine ComfyUI
        ...(server ? {} : { upscale: await upscaleOf(null) }),
        upscaler: HD_UPSCALER,
      });
    }

    let podId: string | null = null;
    if (server) {
      const wanted = typeof body.podId === "string" ? body.podId : preferred;
      const pod = getPod(wanted);
      if (!pod || !podOnline(pod) || !pods.some((p) => p.id === pod.id)) return badRequest(pods.length ? "Der gewählte Pod ist nicht (mehr) verbunden" : "Kein Video-Pod verbunden – erst einen Pod starten");
      podId = pod.id;
    }
    return Response.json(await submitHdJobs(jobs, ids, shortSide, cleanHdMethod(body.method), podId));
  } catch (err) {
    return errorResponse(err);
  }
}
