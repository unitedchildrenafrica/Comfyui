import type { NextRequest } from "next/server";
import { HD_UPSCALER, cleanHdMethod, cleanHdShort, hdPlan, hdPods } from "@/lib/hd";
import { getQueue } from "@/lib/server/history";
import { badRequest, errorResponse } from "@/lib/server/http";
import { getOnlinePods, getPod, podOnline, podRoles, serverMode, withPod } from "@/lib/server/podLink";
import { getJobs } from "@/lib/server/store";
import { findLink, getModelLinks } from "@/lib/server/modelRegistry";
import { hdMissingHere, hdUpscaleHere, submitHdJobs } from "@/lib/server/submit";
import type { JobRecord } from "@/lib/types";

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
      const clips = hdPlan(ids, jobs, shortSide);
      // Modelle (z. B. ein LoRA), die den Clips auf dem Ziel-Pod fehlen – mit Link, falls einer gemerkt ist
      const todo = clips.filter((c) => !c.skip).map((c) => jobs[c.promptId]).filter((j): j is JobRecord => !!j);
      const links = await getModelLinks();
      const missingOf = async (id: string | null) => {
        const list = await (id === null ? hdMissingHere(todo) : withPod(id, () => hdMissingHere(todo))).catch(() => undefined);
        return list?.map((m) => {
          const link = findLink(links, m.name);
          return { ...m, ...(link ? { url: link.url, filename: link.filename } : {}) };
        });
      };
      return Response.json({
        shortSide,
        clips,
        server,
        pods: await Promise.all(pods.map(async (p) => ({ ...p, waiting: waiting[p.id] ?? 0, upscale: await upscaleOf(p.id), missing: await missingOf(p.id) }))),
        preferred,
        imageOnly,
        // Pod-Modus: das eine ComfyUI
        ...(server ? {} : { upscale: await upscaleOf(null), missing: await missingOf(null) }),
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
