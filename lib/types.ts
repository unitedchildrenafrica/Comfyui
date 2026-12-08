// Gemeinsame Typen für Client und Server

import type { AnimateSettings } from "./animate";

export type ImageGenerator = "wai" | "pony" | "anima" | "krea2";

export interface LoraEntry {
  name: string;
  strength: number;
  enabled: boolean;
}

export interface UpscaleSettings {
  enabled: boolean;
  factor: number;
  /** Name des Upscale-Modells oder "lanczos" (ohne Modell) */
  upscaler: string;
  steps: number;
  denoise: number;
}

export interface ImageSettings {
  generator: ImageGenerator;
  /** WAI / Pony */
  checkpoint: string;
  /** WAI / Pony: "auto" oder VAE-Name. Anima / Krea 2: VAE-Name (Node 62) */
  vae: string;
  /** Anima / Krea 2 */
  unet: string;
  textEncoder: string;
  shiftEnabled: boolean;
  shift: number;

  loras: LoraEntry[];
  width: number;
  height: number;
  batchSize: number;
  sampler: string;
  scheduler: string;
  steps: number;
  cfg: number;
  /** null = Zufall */
  seed: number | null;
  clipSkip: number;
  upscale: UpscaleSettings;
  /** ADetailer: Gesichter neu rechnen (Impact Pack FaceDetailer) */
  adetailer: boolean;
  /** ADetailer: Hände neu rechnen */
  adetailerHands?: boolean;
  /** Stärke (denoise) für Gesichter bzw. Hände */
  adetailerDenoise?: number;
  adetailerHandDenoise?: number;

  folder: string;
  promptMode: "single" | "batch";
  positive: string;
  negative: string;
  batchText: string;
}

export interface PromptItem {
  positive: string;
  negative: string;
  name: string;
}

export const H3_BLOCK_KEYS = [
  "subject_definitions",
  "summary",
  "retention_analysis",
  "detailed_description",
  "overall_soundscape",
  "non_diegetic_music",
] as const;

export type H3BlockKey = (typeof H3_BLOCK_KEYS)[number];
export type H3Blocks = Record<H3BlockKey, string>;

export interface H3Ref {
  kind: "image" | "audio" | "video";
  /** Dateiname im ComfyUI-input-Ordner (Rückgabe von /upload/image) */
  filename: string;
  trimStart?: number;
  trimEnd?: number;
  /** Länge der Datei in Sekunden (nur für die Anzeige/Prüfung in der App) */
  duration?: number;
  /** nur Video: Bild, nur Ton oder Bild + Ton nutzen (DaSiWa „media_mode“) */
  mediaMode?: "video" | "audio" | "video_audio";
}

export interface H3Settings {
  mode: string;
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  steps: number;
  scheduler: string;
  sampler: string;
  seed: number | null;
  ditModel: string;
  textEncoder: string;
  loras: LoraEntry[];
  interpolation: boolean;
  livePreview: boolean;
  quality: number;
  /**
   * "H.264": MP4 mit H.264/AAC, 8-bit – lässt sich am iPhone in „Fotos“ sichern.
   * "Auto": DaSiWa-Standard (AV1 per NVENC) – kleiner, aber iPhone-Fotos verwirft es.
   */
  videoCodec?: "H.264" | "Auto";
  /** "batch" = viele Prompts auf einmal (batchText), jeder ein eigener Job */
  promptInput: "blocks" | "full" | "batch";
  blocks: H3Blocks;
  /** Freitext für Nicht-REF2VA-Modi bzw. Modus „Kompletten Prompt einfügen“ */
  fullPrompt: string;
  noDialogue: boolean;
  refs: H3Ref[];
  /** Ref-Tab, aus dem `refs` stammt (1-basiert) */
  refTab?: number;
  /** Nur beim Abschicken: alle Ref-Tabs, damit der Batch pro Clip wechseln kann (wird nicht gespeichert) */
  refTabs?: H3Ref[][];
  /** Nur beim Abschicken: „Tab Extra“ (refTab 0), wird nicht gespeichert */
  refExtra?: H3Ref[] | null;
  /** Clip-Name für die Datei (z. B. „Clip 35“ → Clip_35_00001.mp4), leer = Datum/Uhrzeit */
  clipName?: string;
  /**
   * Bild-Modus (Thumbnails): gleiche Refs und Prompts, aber H3 rechnet nur den kürzesten Take
   * (H3_STILL_SECONDS) in höherer Auflösung und speichert Bilder (PNG) statt eines Videos.
   */
  still?: boolean;
  /** Bild-Modus: Auflösung × Faktor gegenüber der Video-Auflösung (Standard 1,5) */
  stillScale?: number;
  /** Bild-Modus: Upscale-Modell zum Schärfen (×2), leer = aus */
  stillUpscale?: string;
  /**
   * Bild-Modus: womit gerechnet wird. "image" = offizielles MiniMax-H3-Image (echtes Bildmodell,
   * Refs als <Picture N>), "video" = Notlösung über den kürzesten Video-Take. Leer = image, wenn auf dem Pod.
   */
  stillEngine?: "image" | "video";
  /** H3-Image: Fläche in Megapixeln (4 / 8 / 16), Seitenverhältnis aus width/height */
  imageMp?: number;
  /** H3-Image: Modell (diffusion_models), Text-Encoder, VAE */
  imageUnet?: string;
  imageClip?: string;
  imageVae?: string;
  /** H3-Image: Prompt über den Prompt-Erweiterer (Qwen3.5 9B) ausformulieren lassen */
  imagePe?: boolean;
  /** H3-Image: Datei des Prompt-Erweiterers (vom Formular gesetzt, wenn auf dem Pod) */
  imagePeModel?: string;
  /** Video-Batch: Prompts getrennt durch „---“ oder „Clip N“-Zeilen */
  batchText?: string;
}

export interface JobRecord {
  promptId: string;
  /** Server-Modus: Pod, auf dem der Job eingereiht wurde */
  podId?: string;
  kind: "image" | "video";
  /** "wan" = Animieren (Bild → Video mit Wan 2.2) */
  generator: ImageGenerator | "h3" | "wan";
  settings: ImageSettings | H3Settings | AnimateSettings;
  prompt?: PromptItem;
  seed: number;
  batchId?: string;
  index?: number;
  label: string;
  createdAt: number;
  /** „Gelöschte Sets neu generieren“: prompt_id des Original-Jobs */
  restoredFrom?: string;
}

export interface BatchRecord {
  id: string;
  generator: ImageGenerator | "h3";
  promptIds: string[];
  total: number;
  createdAt: number;
}
