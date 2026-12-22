// „In HD neu erstellen“: fertige H3-Clips noch einmal rechnen, diesmal in HD – auf einem zweiten
// Video-Pod, damit der erste weiter produziert. Die HD-Fassungen landen im eigenen Ordner „hd/…“ und
// damit in einem eigenen Bereich der Galerie.
//
// Zwei Wege:
// - "upscale" (Standard): gleicher Seed, GLEICHE Auflösung wie das Original – das ergibt denselben
//   Clip – und im selben Job ein zweiter Durchgang, der das Latent hochskaliert und nachschärft
//   (DaSiWa „MiniMaxH3 Enhanced Upscale“). H3 ist auf ca. 1 MP trainiert; die ComfyUI-Doku rät für
//   mehr zu genau diesem Weg („generate at native size and upscale separately“).
// - "direct": gleicher Seed, aber gleich in der hohen Auflösung gerechnet. Das ist ein ANDERER Take
//   (andere Auflösung = anderes Rauschen), dauert deutlich länger und liegt außerhalb der
//   Trainingsgröße.
import type { PodInfo } from "./podRoles";
import type { H3Settings, JobRecord } from "./types";

/** Oberster Ausgabeordner der HD-Fassungen (Galerie-Bereich „HD“) */
export const HD_FOLDER = "hd";
/** Liegt ein Ausgabe-Unterordner im HD-Bereich? */
export const isHdFolder = (subfolder: string) => subfolder === HD_FOLDER || subfolder.startsWith(HD_FOLDER + "/");
/** H3 rechnet im 32-px-Raster */
export const HD_STEP = 32;
/** kurze Kante: 1088 = 1080p (1920×1088 bei 16:9) */
export const HD_SHORT_DEFAULT = 1088;
export const HD_SHORT_MIN = 768;
export const HD_SHORT_MAX = 1536;
export const HD_PRESETS = [
  { value: 1088, label: "1080p" },
  { value: 960, label: "960p" },
  { value: 864, label: "864p" },
];

const snap = (v: number) => Math.max(HD_STEP, Math.round(v / HD_STEP) * HD_STEP);

export function cleanHdShort(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return HD_SHORT_DEFAULT;
  return Math.min(HD_SHORT_MAX, Math.max(HD_SHORT_MIN, snap(n)));
}

/** Zielgröße: kurze Kante = shortSide, Seitenverhältnis bleibt (im 32-px-Raster). 1344×768 → 1920×1088. */
export function hdSize(width: number, height: number, shortSide: number): { width: number; height: number } {
  const short = cleanHdShort(shortSide);
  const lo = Math.min(width, height);
  const hi = Math.max(width, height);
  if (!(lo > 0)) return { width: short, height: short };
  const long = snap((hi * short) / lo);
  return width >= height ? { width: long, height: short } : { width: short, height: long };
}

export interface HdClip {
  promptId: string;
  label: string;
  from?: { width: number; height: number };
  to?: { width: number; height: number };
  /** Grund, warum der Clip nicht neu erstellt wird */
  skip?: string;
}

/** Was „In HD neu erstellen“ mit den gewählten Jobs tun würde (für die Bestätigung) */
export function hdPlan(ids: string[], jobs: Record<string, JobRecord | undefined>, shortSide: number): HdClip[] {
  return [...new Set(ids)].map((promptId) => {
    const job = jobs[promptId];
    if (!job) return { promptId, label: promptId.slice(0, 8), skip: "keine Einstellungen gespeichert" };
    const base = { promptId, label: job.label };
    if (job.generator !== "h3") return { ...base, skip: job.generator === "wan" ? "Animation (Wan) – geht nur für MiniMax-H3-Videos" : "kein Video" };
    if (job.hd) return { ...base, skip: "ist schon eine HD-Fassung" };
    const s = job.settings as H3Settings;
    if (s.still || job.kind !== "video") return { ...base, skip: "Standbild, kein Video" };
    if (s.hires) return { ...base, skip: "wurde schon beim Erstellen hochskaliert" };
    const from = { width: s.width, height: s.height };
    const to = hdSize(s.width, s.height, shortSide);
    if (to.width * to.height <= from.width * from.height) return { ...base, from, skip: `ist schon ${from.width}×${from.height}` };
    return { ...base, from, to };
  });
}

export type HdMethod = "upscale" | "direct";
export const cleanHdMethod = (v: unknown): HdMethod => (v === "direct" ? "direct" : "upscale");

/** Node des zweiten Durchgangs (ComfyUI-DaSiWa-Nodes) */
export const HD_UPSCALE_NODE = "DaSiWaH3TiledUpscale";
/** Nachschärfen nach dem Hochskalieren (Standard der Node: 1 Schritt, denoise 0.2) */
export const HD_DENOISE = 0.2;
/** Gelernter Latent-Upscaler (LBH, 2D v1) – pod/setup.sh lädt ihn nach models/latent_upscale_models */
export const HD_UPSCALER = {
  filename: "minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors",
  url: "https://huggingface.co/LBH-123-AI/Minimax_h3_latent_Upscaler/resolve/main/minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors",
  sizeBytes: 364_308_928,
};

/** Upscaler aus der Liste der Node: gelernter 2D vor anderen gelernten, sonst „interpolation“ (immer da) */
export function pickUpscaleModel(options: string[]): string {
  const learned = options.filter((o) => o !== "interpolation");
  return learned.find((o) => /2d_conv/i.test(o)) ?? learned[0] ?? "interpolation";
}

// Die Node rechnet: Ziel = int(round(Quelle × Faktor / 32)) × 32 (Python rundet .5 zur geraden Zahl)
const pyRound = (x: number) => {
  const f = Math.floor(x);
  const d = x - f;
  return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
};
export const scaledSize = (from: { width: number; height: number }, scale: number) => ({
  width: pyRound((from.width * scale) / HD_STEP) * HD_STEP,
  height: pyRound((from.height * scale) / HD_STEP) * HD_STEP,
});

/**
 * Faktor für die Hochskalier-Node, der genau auf die Zielgröße führt – mit möglichst viel Abstand zur
 * Rundungsgrenze (1344×768 → 1920×1088 läge mit 1088/768 genau auf der Kante: 59,5 Raster-Schritte).
 */
export function hdScale(from: { width: number; height: number }, to: { width: number; height: number }): number {
  const a = to.width / from.width;
  const b = to.height / from.height;
  const margin = (scale: number) => {
    const hit = scaledSize(from, scale);
    if (hit.width !== to.width || hit.height !== to.height) return -1;
    const off = (v: number) => Math.abs(((v * scale) / HD_STEP) % 1 - 0.5);
    return Math.min(off(from.width), off(from.height));
  };
  return [a, b, (a + b) / 2].sort((x, y) => margin(y) - margin(x))[0];
}

/** Einstellungen der HD-Fassung: wie das Original mit festem Seed; nur bei "direct" gleich in groß */
export function hdSettings(job: JobRecord, shortSide: number, method: HdMethod): H3Settings {
  const s = job.settings as H3Settings;
  return { ...s, ...(method === "direct" ? hdSize(s.width, s.height, shortSide) : {}), seed: job.seed };
}

export interface HdPod {
  id: string;
  gpu?: string;
  /** macht gerade die normalen Videos bzw. Bilder */
  role: "video" | "bild" | null;
}

/**
 * Pods, die Videos rechnen können, und der Vorschlag: ein Video-Pod, der NICHT die normalen Videos
 * macht (am liebsten einer ohne Aufgabe), sonst der Video-Pod selbst.
 */
export function hdPods(online: PodInfo[], roles: { bild: string | null; video: string | null }): { pods: HdPod[]; preferred: string | null; imageOnly: { id: string; gpu?: string }[] } {
  const can = (p: PodInfo) => p.kind !== "bilder" || p.pin === "video";
  const able = online.filter(can).sort((a, b) => a.registeredAt - b.registeredAt || a.id.localeCompare(b.id));
  // verbunden, aber als Bilder-Pod aufgesetzt – der Dialog nennt sie, damit klar ist, warum sie fehlen
  const imageOnly = online.filter((p) => !can(p)).map((p) => ({ id: p.id, ...(p.gpu ? { gpu: p.gpu } : {}) }));
  const pods = able.map((p) => ({ id: p.id, ...(p.gpu ? { gpu: p.gpu } : {}), role: p.id === roles.video ? ("video" as const) : p.id === roles.bild ? ("bild" as const) : null }));
  const preferred = pods.find((p) => p.role === null) ?? pods.find((p) => p.role === "bild") ?? pods[0] ?? null;
  return { pods, preferred: preferred?.id ?? null, imageOnly };
}
