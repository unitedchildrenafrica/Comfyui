import type { NextRequest } from "next/server";
import { postJson } from "@/lib/server/comfy";
import { onAllPods, onPodOrAll, onPromptPod } from "@/lib/server/podOps";
import { getLiveState } from "@/lib/server/events";
import { getHistory, getQueue } from "@/lib/server/history";
import { badRequest, errorResponse } from "@/lib/server/http";
import { getJobs } from "@/lib/server/store";
import { isStudioJob } from "@/lib/studio";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [q, history] = await Promise.all([getQueue(), getHistory(8).catch(() => [])]);
    const ids = [...q.running, ...q.pending].map((e) => e.promptId);
    const jobs = await getJobs([...ids.slice(0, 500), ...history.map((h) => h.promptId)]);
    const describe = (e: { number: number; promptId: string }) => {
      const j = jobs[e.promptId];
      return {
        ...e,
        label: j?.label ?? "Fremder Job",
        generator: j?.generator ?? null,
        kind: j?.kind ?? null,
        batchId: j?.batchId ?? null,
        createdAt: j?.createdAt ?? null,
        // Bereich „KI Influencer“: die normale Warteschlange zeigt diese Jobs nur als Zahl
        studio: isStudioJob(j),
      };
    };
    const { finished: _f, errors: _e, durations: _d, ...live } = getLiveState();
    // Noch offene Jobs pro Batch – damit der Wecker bei einem Video-Batch erst am Ende klingelt
    const openPerBatch: Record<string, number> = {};
    for (const id of ids) {
      const b = jobs[id]?.batchId;
      if (b) openPerBatch[b] = (openPerBatch[b] ?? 0) + 1;
    }
    const recent = history.map((h) => ({
      promptId: h.promptId,
      label: jobs[h.promptId]?.label ?? h.files[0]?.filename ?? "Job",
      generator: jobs[h.promptId]?.generator ?? null,
      // für die Wecker-Glocke: auch Videos aus der ComfyUI-Oberfläche erkennen
      kind: jobs[h.promptId]?.kind ?? (h.files.some((f) => f.kind === "video") ? "video" : "image"),
      status: h.status,
      podId: h.podId ?? null,
      error: h.status === "error" ? (h.error ?? null) : null,
      durationMs: h.durationMs ?? getLiveState().durations[h.promptId] ?? null,
      timestamp: h.timestamp,
      batchId: jobs[h.promptId]?.batchId ?? null,
      studio: isStudioJob(jobs[h.promptId]),
      batchLeft: jobs[h.promptId]?.batchId ? (openPerBatch[jobs[h.promptId].batchId!] ?? 0) : 0,
    }));
    return Response.json({ running: q.running.map(describe), pending: q.pending.map(describe), recent, live });
  } catch (err) {
    return errorResponse(err);
  }
}

/** { action: "delete", ids } | { action: "interrupt", promptId? } | { action: "clear", pod? } – pod = nur dieser Pod */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { action: string; ids?: string[]; promptId?: string; pod?: string };
    if (body.action === "delete") {
      if (!Array.isArray(body.ids) || !body.ids.length) return badRequest("ids fehlen");
      // ComfyUI ignoriert unbekannte IDs → bei mehreren Pods einfach an alle
      const ids = body.ids;
      await onAllPods(() => postJson("/queue", { delete: ids }));
    } else if (body.action === "interrupt") {
      const id = body.promptId;
      // Nur den Pod unterbrechen, auf dem der Job läuft – sonst träfe es den Job des anderen Pods
      if (id) await onPromptPod(id, () => postJson("/interrupt", { prompt_id: id }));
      else await onAllPods(() => postJson("/interrupt", {}));
    } else if (body.action === "clear") {
      await onPodOrAll(body.pod, async () => {
        await postJson("/queue", { clear: true });
        await postJson("/interrupt", {});
      });
    } else return badRequest("Unbekannte Aktion");
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
