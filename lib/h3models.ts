// Video-Modell wechseln: Jedes Modell behält seine eigenen Sampling-Werte (Schritte, Scheduler,
// Sampler). Singularity läuft mit euler/normal/10, 10Eros-Max mit lcm/simple/8 – ohne das müsste man
// bei jedem Umschalten drei Felder von Hand ändern.
import { H3_DIT_VERSIONS } from "./defaults";
import type { H3Settings } from "./types";

export type H3Sampling = Pick<H3Settings, "steps" | "scheduler" | "sampler">;
/** Dateiname → zuletzt mit diesem Modell benutzte Sampling-Werte (liegt im Browser) */
export type H3SamplingMemory = Record<string, H3Sampling>;

const valid = (m: unknown): m is H3Sampling =>
  !!m && typeof m === "object" && Number.isFinite((m as H3Sampling).steps) && typeof (m as H3Sampling).scheduler === "string" && typeof (m as H3Sampling).sampler === "string";

/** Gemerkte Werte des Modells, sonst die empfohlenen der Schnellwahl, sonst null (nichts ändern) */
export function h3SamplingFor(file: string, memory: H3SamplingMemory): H3Sampling | null {
  const own = memory[file];
  if (valid(own)) return { steps: own.steps, scheduler: own.scheduler, sampler: own.sampler };
  return H3_DIT_VERSIONS.find((v) => v.file === file)?.sampling ?? null;
}

/**
 * Wechsel auf `file`: merkt die aktuellen Werte beim alten Modell und liefert die des neuen.
 * Sampler/Scheduler, die der Pod nicht anbietet (Listen bekannt und Wert fehlt), bleiben unverändert.
 */
export function switchH3Model(
  s: Pick<H3Settings, "ditModel" | "steps" | "scheduler" | "sampler">,
  file: string,
  memory: H3SamplingMemory,
  pod?: { samplers: string[]; schedulers: string[] },
): { patch: Partial<H3Settings>; memory: H3SamplingMemory; applied: H3Sampling | null } {
  if (file === s.ditModel) return { patch: {}, memory, applied: null };
  const next: H3SamplingMemory = { ...memory, [s.ditModel]: { steps: s.steps, scheduler: s.scheduler, sampler: s.sampler } };
  const want = h3SamplingFor(file, next);
  if (!want) return { patch: { ditModel: file }, memory: next, applied: null };
  const ok = (list: string[] | undefined, v: string) => !list?.length || list.includes(v);
  const applied: H3Sampling = {
    steps: want.steps,
    scheduler: ok(pod?.schedulers, want.scheduler) ? want.scheduler : s.scheduler,
    sampler: ok(pod?.samplers, want.sampler) ? want.sampler : s.sampler,
  };
  return { patch: { ditModel: file, ...applied }, memory: next, applied };
}
