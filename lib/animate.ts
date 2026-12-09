// „Animieren“: Bild → kurzes Video/GIF mit Wan 2.2 I2V 14B (Client + Server).
// Die Modelle liegen nicht dauerhaft auf dem Pod, sondern werden bei Bedarf über
// „Modelle laden“ geholt (gleicher Download wie auf der Modelle-Seite).

import type { ModelType } from "./modelLinks";

const HF22 = "https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files";
const HF21 = "https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files";
const LIGHTX2V = "https://huggingface.co/lightx2v/Wan2.2-Distill-Loras/resolve/main";
/** alte Lightning-v1-Dateien – liegen evtl. noch auf dem Pod, gehören nicht in die Motion-LoRA-Liste */
const OLD_LIGHTNING = ["wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors", "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors"];

export interface WanFile {
  filename: string;
  type: ModelType;
  url: string;
  /** ungefähre Größe – für die Platz-Prüfung vor dem Download */
  sizeBytes: number;
  /** /object_info-Node und -Feld, in dessen Liste die Datei auftaucht */
  node: "UNETLoader" | "CLIPLoader" | "VAELoader" | "LoraLoaderModelOnly";
  field: "unet_name" | "clip_name" | "vae_name" | "lora_name";
}

export const WAN_FILES: WanFile[] = [
  {
    filename: "wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors",
    type: "unet",
    url: `${HF22}/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors`,
    sizeBytes: 14.3e9,
    node: "UNETLoader",
    field: "unet_name",
  },
  {
    filename: "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors",
    type: "unet",
    url: `${HF22}/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors`,
    sizeBytes: 14.3e9,
    node: "UNETLoader",
    field: "unet_name",
  },
  {
    filename: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
    type: "text_encoder",
    url: `${HF21}/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`,
    sizeBytes: 6.7e9,
    node: "CLIPLoader",
    field: "clip_name",
  },
  {
    filename: "wan_2.1_vae.safetensors",
    type: "vae",
    url: `${HF22}/vae/wan_2.1_vae.safetensors`,
    sizeBytes: 0.26e9,
    node: "VAELoader",
    field: "vae_name",
  },
  // Lightning „1022“ (Oktober-Version von lightx2v): behält deutlich mehr natürliche Bewegung als
  // die alte v1, die für den Zeitlupen-/Steif-Effekt bekannt ist. Immer als Paar.
  {
    filename: "wan2.2_i2v_A14b_high_noise_lora_rank64_lightx2v_4step_1022.safetensors",
    type: "lora",
    url: `${LIGHTX2V}/wan2.2_i2v_A14b_high_noise_lora_rank64_lightx2v_4step_1022.safetensors`,
    sizeBytes: 0.64e9,
    node: "LoraLoaderModelOnly",
    field: "lora_name",
  },
  {
    filename: "wan2.2_i2v_A14b_low_noise_lora_rank64_lightx2v_4step_1022.safetensors",
    type: "lora",
    url: `${LIGHTX2V}/wan2.2_i2v_A14b_low_noise_lora_rank64_lightx2v_4step_1022.safetensors`,
    sizeBytes: 0.74e9,
    node: "LoraLoaderModelOnly",
    field: "lora_name",
  },
];

export const WAN_TOTAL_GB = Math.round(WAN_FILES.reduce((a, f) => a + f.sizeBytes, 0) / 1e9);

/** Node-Klassen, ohne die der Workflow nicht läuft */
/** optional: macht den Negativ-Prompt bei CFG 1 wirksam (ComfyUI-KJNodes) */
export const WAN_NAG_NODE = "WanVideoNAG";

export const WAN_REQUIRED_NODES = [
  "WanImageToVideo",
  "UNETLoader",
  "CLIPLoader",
  "VAELoader",
  "LoraLoaderModelOnly",
  "ModelSamplingSD3",
  "KSamplerAdvanced",
  "ImageScale",
  "VHS_VideoCombine",
] as const;

/** Lightning-LoRAs gehören zum Grundgerüst und tauchen nicht in der LoRA-Auswahl auf */
export const isBaseWanLora = (name: string) => OLD_LIGHTNING.includes(name) || WAN_FILES.some((f) => f.type === "lora" && f.filename === name);

/**
 * Motion-LoRA für Wan 2.2: meist zwei Dateien (High-Noise und Low-Noise). Eine Seite darf
 * leer bleiben – dann wirkt die LoRA nur in dieser Stufe.
 */
export interface WanLora {
  high: string;
  low: string;
  strength: number;
  enabled: boolean;
  /** Civitai-/Hugging-Face-Seite der LoRA – zum Nachladen, wenn sie auf dem Pod fehlt */
  url?: string;
}

export interface AnimateTemplate {
  id: string;
  name: string;
  /** Wozu das Bild passen sollte (Pose, Blickwinkel) – nur Anzeige */
  hint: string;
  prompt: string;
  loras: WanLora[];
  seconds: number;
}

export const ANIMATE_QUALITIES = [
  { value: "480p", label: "480p (schnell)", area: 832 * 480 },
  { value: "576p", label: "576p", area: 1024 * 576 },
  { value: "720p", label: "720p (langsam)", area: 1280 * 720 },
] as const;

export type AnimateQuality = (typeof ANIMATE_QUALITIES)[number]["value"];

export interface AnimateSettings {
  /** Startbild im input-Ordner des Pods (Rückgabe von /api/upload) */
  image: string;
  /** Originalgröße des Bildes – daraus wird das Seitenverhältnis abgeleitet */
  imageWidth: number;
  imageHeight: number;
  /** Vorlage, aus der Prompt und LoRAs stammen (nur Anzeige) */
  templateId: string | null;
  templateName?: string;
  prompt: string;
  loras: WanLora[];
  seconds: number;
  quality: AnimateQuality;
  /** 4 = Lightning-Standard; mehr Schritte = etwas feiner, aber langsamer */
  steps: number;
  seed: number | null;
  gif: boolean;
  /**
   * Mehr Bewegung: zwei zusätzliche Schritte am Anfang auf dem High-Noise-Modell OHNE Lightning-LoRA
   * (echtes CFG). Lightning auf High-Noise macht die Bewegung steif und zäh – das High-Noise-Modell
   * legt aber die Bewegung fest. Dauert etwa doppelt so lange.
   */
  moreMotion?: boolean;
  /** RIFE: Zwischenbilder rechnen, 16 → 32/48 fps (flüssiger, kostet kaum Zeit) */
  interpolate?: boolean;
  /** RIFE-Faktor: 2 = 32 fps (Standard), 3 = 48 fps (nur alte Jobs – ×3 „schwimmt“ eher) */
  interpMultiplier?: number;
  /**
   * Mund ruhig: Wan lässt Figuren gern reden. NAG (WanVideoNAG aus KJNodes) macht den Negativ-Prompt
   * mit den Mund-Begriffen auch bei CFG 1 (Lightning) wirksam; dazu ein ruhiger Lippen-Satz im Prompt.
   */
  quietMouth?: boolean;
  /** NAG-Stärke 0–20 (Standard 11; über ~20 Artefakte) */
  nagScale?: number;
  /** Dateiname (ohne Endung), leer = „clip“ */
  name: string;
}

export const ANIMATE_FPS = 16;
/** bevorzugtes RIFE-Modell (liegt auf Video-Pods, siehe pod/setup.sh) */
export const RIFE_MODEL = "rife_v4.26.safetensors";
export const ANIMATE_MIN_SECONDS = 2;
export const ANIMATE_MAX_SECONDS = 8;
/** längere Seite des GIFs – hält die Datei klein genug zum Teilen */
export const GIF_MAX_SIDE = 512;

export function defaultAnimateSettings(): AnimateSettings {
  return {
    image: "",
    imageWidth: 0,
    imageHeight: 0,
    templateId: null,
    prompt: "",
    loras: [],
    seconds: 5,
    quality: "480p",
    steps: 4,
    seed: null,
    gif: true,
    moreMotion: false,
    interpolate: true,
    interpMultiplier: 2,
    quietMouth: true,
    nagScale: NAG_DEFAULT,
    name: "",
  };
}

const round16 = (v: number) => Math.max(256, Math.round(v / 16) * 16);

/** Videogröße aus Seitenverhältnis des Bildes und Qualitätsstufe (Vielfache von 16) */
export function animateSize(imageWidth: number, imageHeight: number, quality: AnimateQuality) {
  const area = ANIMATE_QUALITIES.find((q) => q.value === quality)?.area ?? ANIMATE_QUALITIES[0].area;
  const aspect = imageWidth > 0 && imageHeight > 0 ? imageWidth / imageHeight : 832 / 480;
  const width = round16(Math.sqrt(area * aspect));
  const height = round16(area / Math.sqrt(area * aspect));
  return { width, height };
}

/** GIF-Größe: längere Seite GIF_MAX_SIDE, gerade Zahlen */
export function gifSize(width: number, height: number) {
  const f = Math.min(1, GIF_MAX_SIDE / Math.max(width, height));
  const even = (v: number) => Math.max(2, Math.round((v * f) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Wan braucht 4n+1 Frames: 5 s bei 16 fps → 81 */
export function animateFrames(seconds: number) {
  const s = Math.min(ANIMATE_MAX_SECONDS, Math.max(ANIMATE_MIN_SECONDS, Math.round(seconds)));
  return s * ANIMATE_FPS + 1;
}

export const ANIMATE_SMOOTH = [
  { value: "1", label: "Aus (16 fps)" },
  { value: "2", label: "32 fps" },
] as const;

/** positiv formuliert – Wörter wie „talking“ im positiven Prompt lösen eher Sprechen aus */
export const QUIET_MOUTH_POSITIVE = "The lips stay gently closed and relaxed the whole time, calm steady breathing through the nose.";
export const QUIET_MOUTH_NEGATIVE = "说话，讲话，嘴在动，嘴巴动，张嘴说话，对口型，talking, speaking, mouth moving, lip movement, lip sync, open mouth";
export const NAG_DEFAULT = 11;
export const NAG_MAX = 20;

/** Prompt mit angehängtem „Mund ruhig“-Satz */
export function withQuietMouth(prompt: string) {
  const p = prompt.trim();
  if (!p) return QUIET_MOUTH_POSITIVE;
  return /[.!?]$/.test(p) ? `${p} ${QUIET_MOUTH_POSITIVE}` : `${p}. ${QUIET_MOUTH_POSITIVE}`;
}

/** Schritte ohne Lightning bei „Mehr Bewegung“ (CFG > 1, vor den Lightning-Schritten) */
// Mit 2 Schritten bei CFG 3.5 wurde es zu hektisch; mit Lightning 1022 reicht 1 Schritt bei CFG 2
export const MOTION_STEPS = 1;
export const MOTION_CFG = 2;

/** Lightning-Schritte auf High-/Low-Noise aufteilen (erste Hälfte High) */
export function stepSplit(steps: number) {
  const total = Math.min(20, Math.max(2, Math.round(steps)));
  return { total, split: Math.ceil(total / 2) };
}

export function activeWanLoras(loras: WanLora[]) {
  return loras.filter((l) => l.enabled && (l.high || l.low));
}

/**
 * Zur High-Datei die passende Low-Datei raten (gleicher Name mit „low“ statt „high“),
 * damit man bei LoRA-Paaren nur eine Datei auswählen muss.
 */
export function pairedLora(name: string, all: string[], want: "high" | "low"): string {
  const word = want === "low" ? "high" : "low";
  const to = want;
  if (!new RegExp(word, "i").test(name)) return "";
  const sameCase = (m: string) => (m === m.toUpperCase() ? to.toUpperCase() : m[0] === m[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to);
  const guess = name.replace(new RegExp(word, "gi"), sameCase);
  return all.find((x) => x === guess) ?? all.find((x) => x.toLowerCase() === guess.toLowerCase()) ?? "";
}

/** Dateiname für die Ausgabe: nur harmlose Zeichen */
export function safeAnimateName(name: string) {
  return name.trim().replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
}

export function builtinAnimateTemplates(): AnimateTemplate[] {
  return [
    { id: "kniend", name: "Kniend, Beine gespreizt", hint: "Bild: kniend, frontal, Beine gespreizt", prompt: "", loras: [], seconds: 5 },
    { id: "hinten", name: "Stehend von hinten", hint: "Bild: stehend, Ansicht von hinten", prompt: "", loras: [], seconds: 5 },
  ];
}

/** nur http(s)-Links übernehmen */
export function cleanUrl(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Vorlagen aus eingefügtem Text lesen (z. B. Antwort von Grok): ein JSON-Objekt, eine Liste oder
 * { templates: [...] }, auch in ```json … ```-Blöcken oder mit Text drumherum.
 */
export function parseTemplatesText(text: string): { templates: Partial<AnimateTemplate>[]; error: string | null } {
  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(m[1]);
  const first = text.search(/[[{]/);
  if (first >= 0) candidates.push(text.slice(first, Math.max(text.lastIndexOf("}"), text.lastIndexOf("]")) + 1));
  const templates: Partial<AnimateTemplate>[] = [];
  let parsedAny = false;
  for (const c of candidates) {
    let data: unknown;
    try {
      data = JSON.parse(c.trim());
    } catch {
      continue;
    }
    parsedAny = true;
    const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { templates?: unknown }).templates) ? (data as { templates: unknown[] }).templates : [data];
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const t = raw as Record<string, unknown>;
      if (typeof t.name !== "string" && typeof t.prompt !== "string") continue;
      const loras = (Array.isArray(t.loras) ? t.loras : []).flatMap((l): WanLora[] => {
        if (!l || typeof l !== "object") return [];
        const x = l as Record<string, unknown>;
        const high = typeof x.high === "string" ? x.high.trim() : "";
        const low = typeof x.low === "string" ? x.low.trim() : "";
        if (!high && !low) return [];
        const strength = Number(x.strength);
        return [{ high, low, strength: Number.isFinite(strength) ? strength : 1, enabled: true, url: cleanUrl(x.url) }];
      });
      templates.push({
        name: typeof t.name === "string" ? t.name : undefined,
        hint: typeof t.hint === "string" ? t.hint : "",
        prompt: typeof t.prompt === "string" ? t.prompt : "",
        seconds: Number(t.seconds) || 5,
        loras,
      });
    }
    if (templates.length) break;
  }
  if (templates.length) return { templates, error: null };
  return { templates, error: parsedAny ? "JSON gefunden, aber keine Vorlage darin (name/prompt fehlen)" : "Kein gültiges JSON gefunden – den ganzen Block von Grok kopieren" };
}

/**
 * Welche Datei einer Civitai-/HF-Version gehört zu welcher gewünschten LoRA-Datei?
 * Erst exakter Name (ohne Groß/Klein), sonst nach „high“/„low“ im Namen, bei nur einer
 * Datei diese. Grok kennt die Dateinamen nicht immer genau – so passt es trotzdem.
 */
export function matchLoraFiles<F extends { filename: string }>(
  wanted: { name: string; side: "high" | "low" }[],
  files: F[],
): { name: string; file: F | null }[] {
  const lower = (s: string) => s.toLowerCase();
  const loras = files.filter((f) => /\.(safetensors|pt|ckpt|bin)$/i.test(f.filename));
  return wanted.map(({ name, side }) => {
    const exact = loras.find((f) => lower(f.filename) === lower(name));
    if (exact) return { name, file: exact };
    const bySide = loras.filter((f) => new RegExp(side, "i").test(f.filename) && !new RegExp(side === "high" ? "low" : "high", "i").test(f.filename));
    if (bySide.length === 1) return { name, file: bySide[0] };
    if (loras.length === 1) return { name, file: loras[0] };
    return { name, file: null };
  });
}
