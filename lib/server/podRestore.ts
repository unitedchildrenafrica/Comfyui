import { createHash } from "node:crypto";
import { type JobHint, type PodFolders, type PodRestoreJob, matchJob, podFileKind } from "../podRestore";
import { ComfyUnavailableError, comfyFetch } from "./comfy";
import { podHistory } from "./history";
import { type PodFile, fetchPodFiles } from "./mirror";
import { getOnlinePods, getPod, podOnline, withPod } from "./podLink";
import { jobSummaries } from "./restore";
import { folderStats } from "./zip";

// „Ordner vom Pod zurückholen“ (Server-Modus). Die Dateiliste kommt von der App auf dem Pod
// (/_app/api/outputs – nicht aus dem ComfyUI-Verlauf, der bei jedem Neustart von ComfyUI leer ist),
// die Dateien selbst wie beim Spiegeln über /view von ComfyUI.

export class PodRestoreError extends Error {}

const UPDATE_HINT = "Die App auf dem Pod ist zu alt dafür – auf dem Pod „bash /workspace/start-frontend.sh“ ausführen, dann nochmal versuchen.";

const g = globalThis as unknown as { __podRestore?: { job: PodRestoreJob | null } };
const st = (g.__podRestore ??= { job: null });

export const restoreJob = (): PodRestoreJob | null => st.job;

async function podJson<T>(path: string, timeoutMs = 60_000): Promise<T> {
  const res = await comfyFetch(`/_app${path}`, { timeoutMs });
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    throw new PodRestoreError(UPDATE_HINT);
  }
  if (!res.ok) throw new PodRestoreError(`Pod antwortet mit HTTP ${res.status}`);
  // Eine alte Pod-App liefert hier womöglich etwas anderes als JSON
  if (!(res.headers.get("content-type") ?? "").includes("json")) {
    await res.body?.cancel().catch(() => {});
    throw new PodRestoreError(UPDATE_HINT);
  }
  return (await res.json()) as T;
}

const message = (err: unknown) => (err instanceof ComfyUnavailableError || err instanceof PodRestoreError ? err.message : `Pod antwortet nicht (${(err as Error).message})`);

/** Ordner auf allen verbundenen Pods, mit Anzahl dort und hier */
export async function podFolders(): Promise<PodFolders[]> {
  const pods = getOnlinePods();
  if (!pods.length) return [];
  const local = await folderStats();
  return Promise.all(
    pods.map(async (p) => {
      try {
        const r = await withPod(p.id, () => podJson<{ stats?: Record<string, { files: number; bytes: number }> }>("/api/zip?list=1&stats=1"));
        const folders = Object.entries(r.stats ?? {})
          .filter(([, s]) => s.files > 0)
          .map(([folder, s]) => ({ folder, files: s.files, bytes: s.bytes, here: local[folder]?.files ?? 0 }))
          .sort((a, b) => a.folder.localeCompare(b.folder));
        return { id: p.id, gpu: p.gpu, folders };
      } catch (err) {
        return { id: p.id, gpu: p.gpu, folders: [], error: message(err) };
      }
    }),
  );
}

interface Listed {
  subfolder: string;
  filename: string;
  size: number;
  mtime: number;
}

/** prompt_id für Dateien, zu denen sich kein Job mehr findet (dateinamentauglich, stabil je Datei) */
const unknownId = (f: { subfolder: string; filename: string }) => `pod-${createHash("sha1").update(`${f.subfolder}/${f.filename}`).digest("hex").slice(0, 16)}`;

async function plan(podId: string, folder: string): Promise<PodFile[]> {
  const { files } = await withPod(podId, () => podJson<{ files: Listed[] }>(`/api/outputs?folder=${encodeURIComponent(folder)}`, 5 * 60_000));
  // 1. ComfyUI-Verlauf des Pods, soweit noch da: derselbe Job wie beim ersten Kopieren – sonst holte
  //    der Spiegel die Datei später ein zweites Mal unter anderem Namen
  const fromHistory = new Map<string, { promptId: string; timestamp: number; durationMs: number | null }>();
  try {
    for (const e of await withPod(podId, () => podHistory(2000))) {
      if (e.status !== "success") continue;
      for (const f of e.files) if (f.type === "output") fromHistory.set(`${f.subfolder}/${f.filename}`, { promptId: e.promptId, timestamp: e.timestamp, durationMs: e.durationMs });
    }
  } catch {}
  // 2. sonst der Job mit diesem Ordner und Namen (Einstellungen liegen auf dem Server)
  const byLabel = new Map<string, JobHint[]>();
  for (const j of await jobSummaries().catch(() => [])) byLabel.set(j.label, [...(byLabel.get(j.label) ?? []), { promptId: j.promptId, folder: j.folder, label: j.label, createdAt: j.createdAt }]);
  return files
    .filter((f) => f && typeof f.filename === "string" && typeof f.subfolder === "string" && f.size > 0)
    .map((f) => {
      const h = fromHistory.get(`${f.subfolder}/${f.filename}`);
      const job = h ? null : matchJob(f, byLabel);
      return {
        filename: f.filename,
        subfolder: f.subfolder,
        kind: podFileKind(f.filename),
        size: f.size,
        promptId: h?.promptId ?? job?.promptId ?? unknownId(f),
        timestamp: h?.timestamp || f.mtime || Date.now(),
        durationMs: h?.durationMs ?? null,
      };
    });
}

/** Startet das Zurückholen im Hintergrund – es läuft auf dem Server weiter, auch wenn die Seite zugeht. */
export async function startRestore(podId: string, folder: string): Promise<PodRestoreJob> {
  if (st.job?.running) throw new PodRestoreError(`Es läuft schon: „${st.job.folder}“ wird gerade geholt.`);
  const pod = getPod(podId);
  if (!pod || !podOnline(pod)) throw new PodRestoreError("Dieser Pod ist nicht verbunden.");
  if (!folder.trim()) throw new PodRestoreError("Ordner fehlt");
  const job: PodRestoreJob = { pod: podId, folder, running: true, total: 0, fetched: 0, present: 0, failed: [], failedCount: 0, bytes: 0, bytesDone: 0, startedAt: Date.now() };
  st.job = job;
  let files: PodFile[];
  try {
    files = await plan(podId, folder);
  } catch (err) {
    Object.assign(job, { running: false, finishedAt: Date.now(), error: message(err) });
    throw new PodRestoreError(job.error!);
  }
  if (!files.length) {
    Object.assign(job, { running: false, finishedAt: Date.now(), error: `Auf dem Pod liegt in „${folder}“ nichts.` });
    throw new PodRestoreError(job.error!);
  }
  job.total = files.length;
  job.bytes = files.reduce((s, f) => s + f.size, 0);
  console.log(`[restore] „${folder}“ vom Pod ${podId}: ${files.length} Dateien`);
  void withPod(podId, () =>
    fetchPodFiles(files, (result, f, error) => {
      job.bytesDone += f.size;
      if (result === "fetched") job.fetched++;
      else if (result === "present") job.present++;
      else {
        job.failedCount++;
        if (job.failed.length < 20) job.failed.push({ file: `${f.subfolder}/${f.filename}`, error: error ?? "Fehler" });
        console.warn(`[restore] ${f.subfolder}/${f.filename}: ${error}`);
      }
    }),
  )
    .catch((err) => {
      job.error = message(err);
    })
    .finally(() => {
      job.running = false;
      job.finishedAt = Date.now();
      console.log(`[restore] „${folder}“: ${job.fetched} geholt, ${job.present} lagen schon da, ${job.failedCount} fehlgeschlagen`);
    });
  return job;
}
