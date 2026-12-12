"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { H3_DIT_EROS, H3_DIT_VERSIONS, isSingularityV2 } from "@/lib/defaults";
import type { DownloadJob } from "@/lib/server/downloads";

const gb = (b: number) => (b / 1e9).toFixed(1).replace(".", ",");

/**
 * Schnellwahl zwischen den Video-Modellen (Singularity v1.3, 10Eros-Max, Singularity V2). Fehlt eines
 * auf dem Pod, lädt ein Knopf es nach – der Download läuft auf dem Pod, ComfyUI und die Warteschlange
 * bleiben. Beim Umschalten setzt das Formular die Sampling-Werte des Modells (lib/h3models.ts).
 */
export function SingularitySwitch({ value, available, onChange, onReload }: { value: string; available: string[]; onChange: (file: string) => void; onReload: () => void }) {
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const reloaded = useRef(new Set<string>());

  const jobOf = (file: string) => jobs.filter((j) => j.filename === file).sort((a, b) => b.startedAt - a.startedAt)[0];
  // Eine halb geladene Datei kann schon in der ComfyUI-Liste stehen – wählbar erst nach dem Download
  const has = (file: string) => available.includes(file) && jobOf(file)?.status !== "running";
  const missing = H3_DIT_VERSIONS.filter((v) => !has(v.file));
  const running = jobs.some((j) => j.status === "running" && H3_DIT_VERSIONS.some((v) => v.file === j.filename));

  const poll = useCallback(async () => {
    try {
      setJobs((await api<{ downloads: DownloadJob[] }>("/api/models/downloads")).downloads);
    } catch {}
  }, []);

  // Läuft schon ein Download (Seite neu geöffnet)? Danach alle 3 s, solange einer läuft.
  useEffect(() => {
    poll();
  }, [poll]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, [running, poll]);

  // Fertig geladen → Modell-Liste einmal neu holen, damit die Fassung wählbar wird
  useEffect(() => {
    for (const j of jobs)
      if (j.status === "done" && H3_DIT_VERSIONS.some((v) => v.file === j.filename) && !reloaded.current.has(j.id)) {
        reloaded.current.add(j.id);
        onReload();
      }
  }, [jobs, available, onReload]);

  if (!available.length) return null;

  async function load(v: (typeof H3_DIT_VERSIONS)[number]) {
    setError(null);
    setStarting(v.file);
    try {
      const res = await api<{ downloads: DownloadJob[]; errors?: string[] }>("/api/models/downloads", {
        method: "POST",
        body: JSON.stringify({ items: [{ url: v.url, type: "unet", filename: v.file, sizeBytes: v.sizeBytes, title: v.name, use: "video" }] }),
      });
      if (res.errors?.length) setError(res.errors.join(" · "));
      setJobs(res.downloads ?? []);
      poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5 rounded-xl bg-bg p-1" role="group" aria-label="Video-Modell">
        {H3_DIT_VERSIONS.map((v) => {
          const there = has(v.file);
          const job = jobOf(v.file);
          const loading = !there && (job?.status === "running" || starting === v.file);
          if (there)
            return (
              <button
                key={v.file}
                type="button"
                aria-pressed={value === v.file}
                onClick={() => onChange(v.file)}
                className={`min-h-10 flex-1 rounded-lg px-3 text-sm font-medium transition ${value === v.file ? "bg-accent text-white" : "text-soft hover:bg-card"}`}
              >
                {v.name}
              </button>
            );
          return (
            <button key={v.file} type="button" disabled={loading} onClick={() => load(v)} className="min-h-10 flex-1 rounded-lg border border-dashed border-line px-3 text-sm text-soft disabled:opacity-70">
              {loading
                ? job?.total
                  ? `${v.label} lädt … ${Math.floor((job.received / job.total) * 100)} % (${gb(job.received)} / ${gb(job.total)} GB)`
                  : `${v.label} lädt …`
                : `⬇ ${v.label} laden (${gb(v.sizeBytes)} GB)`}
            </button>
          );
        })}
      </div>
      {missing.map((v) => {
        const job = jobOf(v.file);
        return job?.status === "error" ? (
          <p key={v.file} className="text-xs text-red-300">
            {v.label}: Download fehlgeschlagen – {job.error ?? "unbekannter Fehler"}
          </p>
        ) : null;
      })}
      {error && <p className="text-xs text-red-300">{error}</p>}
      {running && <p className="text-xs text-muted">Der Download läuft auf dem Pod weiter, auch wenn du die Seite schließt. Die Warteschlange bleibt.</p>}
      {value === H3_DIT_EROS && (
        <p className="text-xs text-muted">10Eros-Max hat Turbo eingebaut: keine Turbo-LoRA dazu, 6–12 Steps. Laut Modellkarte klingt der Ton mit lcm am besten, res_multistep / simple bewegt sich am besten.</p>
      )}
      {isSingularityV2(value) && (
        <p className="text-xs text-muted">V2 machte im Vergleich Kachel-Muster im Hintergrund – v1.3 ist die bessere Fassung.</p>
      )}
    </div>
  );
}
