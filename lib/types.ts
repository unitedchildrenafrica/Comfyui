// Gemeinsame Typen für Client und Server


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

/** Eintrag der Ref-Bibliothek: eine Referenz mit Namen und (optional) Ordner */
export interface LibRef extends H3Ref {
  id: string;
  /** eindeutiger Name – im Prompt als „<Name>“ oder in der Zeile „Refs: Name, …“ */
  name: string;
  /** Ordner-Pfad zum Sortieren („Charaktere“, „Love Island/Charakter/Elsa“ …), leer = ohne Ordner */
  folder: string;
  /** Pfad beim Ordner-/ZIP-Upload („Love Island/Charakter/Elsa/front.png“) – erkennt schon Hochgeladenes */
  origin?: string;
  /** Kurze Beschreibung für Claude (was die Referenz zeigt) – steht nur in der Namensliste */
  desc?: string;
  addedAt?: number;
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
  /** Video-VAE (leer = die aus dem Workflow, fp16) */
  videoVae?: string;
  /**
   * Größe der Referenzbilder: "match" = auf Videogröße verkleinert (schnell), "max" = bis 2048 px
   * kurze Kante (genauere Gesichter/Details, deutlich langsamer)
   */
  refImageSize?: "match" | "max";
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
  /** Woher die Referenzen ohne Kopfzeile kommen: Ref-Tabs (Standard) oder Ref-Bibliothek */
  /** Ton-Referenzen automatisch auf so viele Sekunden kürzen (Standard 4,5), 0 = aus */
  audioCut?: number;
  refSource?: "tabs" | "library";
  /** Nur beim Abschicken: die ganze Ref-Bibliothek (wird nicht im Job gespeichert) */
  refLibrary?: LibRef[];
  /** Nur beim Abschicken: angetippte Auswahl aus der Bibliothek (IDs, Reihenfolge = Tag-Nummer) */
  refPick?: string[];
  /** Clip-Name für die Datei (z. B. „Clip 35“ → Clip_35_00001.mp4), leer = Datum/Uhrzeit */
  clipName?: string;
  /** Oberster Ausgabeordner statt „video“ – z. B. „ki-influencer/jade/reels“ (Bereich „KI Influencer“) */
  outFolder?: string;
  /**
   * Bild-Modus (Thumbnails): gleiche Refs und Prompts, aber H3 rechnet nur den kürzesten Take
   * (H3_STILL_SECONDS) in höherer Auflösung und speichert Bilder (PNG) statt eines Videos.
   */
  still?: boolean;
  /** Bild-Modus: eigene Auflösung (Standard 1920×1088 = natives 1080p im 32-px-Raster) */
  stillWidth?: number;
  stillHeight?: number;
  /** Video-Batch: Prompts getrennt durch „---“ oder „Clip N“-Zeilen */
  batchText?: string;
  /**
   * Sigma-Shift vor dem Guider (Node MiniMaxH3SigmaShift), z. B. für 10Eros-Max-Turbo.
   * Fehlt = die Node kommt nicht in den Workflow (bisheriges Verhalten).
   */
  sigmaShift?: { video: number; audio: number };
  /**
   * Zweiter Durchgang im selben Job: Latent hochskalieren und nachschärfen (wie „In HD neu erstellen“,
   * Weg „upscale“) – z. B. „Bild animieren“ in 1080p.
   */
  hires?: { scale: number; upscaleModel: string; denoise: number };
  /** Zusätzlich ein GIF speichern (VideoHelperSuite). Mit Größe wird es dafür verkleinert, ohne = wie das Video */
  gif?: { width?: number; height?: number };
  /** „Bild animieren“ mit MiniMax H3 (I2VA): Formularstand für „Einstellungen übernehmen“ */
  animate?: import("./animateH3").H3AnimateSettings;
}

/** Was von den Einstellungen alter Wan-Clips noch gelesen wird (Prompt-Export) */
export interface OldWanSettings {
  prompt: string;
}

export interface JobRecord {
  promptId: string;
  /** Server-Modus: Pod, auf dem der Job eingereiht wurde */
  podId?: string;
  kind: "image" | "video";
  /** "wan" = alte Animation aus Wan 2.2: läuft nicht mehr, die Clips bleiben in der Galerie */
  generator: ImageGenerator | "h3" | "wan";
  settings: ImageSettings | H3Settings | OldWanSettings;
  prompt?: PromptItem;
  seed: number;
  batchId?: string;
  index?: number;
  label: string;
  createdAt: number;
  /** „Gelöschte Sets neu generieren“: prompt_id des Original-Jobs */
  restoredFrom?: string;
  /** „In HD neu erstellen“ (lib/hd.ts) – die Datei liegt dann unter „hd/…“ */
  hd?: {
    /** prompt_id des Original-Clips */
    of: string;
    method: "upscale" | "direct";
    /** Größe der HD-Fassung */
    width: number;
    height: number;
    /** nur "upscale": zweiter Durchgang der Hochskalier-Node */
    scale?: number;
    upscaleModel?: string;
    denoise?: number;
  };
}

export interface BatchRecord {
  id: string;
  generator: ImageGenerator | "h3";
  promptIds: string[];
  total: number;
  createdAt: number;
}
