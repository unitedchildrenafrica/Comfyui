import { AUDIO_CUT_DEFAULT } from "./h3refs";
import { emptyBlocks } from "./h3prompt";
import type { H3Settings, ImageGenerator, ImageSettings } from "./types";

export const DEFAULT_NEGATIVE = "lowres, bad anatomy, bad hands, watermark, text";

export const ASPECTS = [
  { id: "portrait", label: "Portrait", width: 768, height: 1152 },
  { id: "landscape", label: "Landscape", width: 1152, height: 768 },
  { id: "square", label: "Square", width: 1024, height: 1024 },
] as const;

/** Krea 2 Turbo: eigene Formate (Vielfache von 16) */
export const KREA2_ASPECTS = [
  { id: "portrait", label: "Hoch", width: 896, height: 1152 },
  { id: "portrait-narrow", label: "Hoch schmal", width: 832, height: 1216 },
  { id: "square", label: "Quadrat", width: 1024, height: 1024 },
  { id: "landscape", label: "Quer", width: 1152, height: 896 },
  { id: "landscape-wide", label: "Quer breit", width: 1216, height: 832 },
] as const;

/** Vorbelegte Krea-2-LoRAs – erscheinen nur, wenn die Datei auf dem Pod liegt */
export const KREA2_LORA_PRESETS = [
  { label: "NSFW AIO", file: "krea2_aio_nsfw.safetensors", strength: 0.8 },
  { label: "NSFW v2", file: "krea2_nsfw_v2.safetensors", strength: 0.8 },
  { label: "Turbo NSFW", file: "krea2_turbo_nsfw.safetensors", strength: 1.0 },
] as const;

/** Standarddateien für Krea 2 (Vorauswahl in den Dropdowns) */
export const KREA2_FILES = {
  // LUSTIFY! v10 (Krea 2 Turbo fp8) – lädt pod/setup.sh statt des Standard-Turbo-Modells
  unet: "lustify-v10-krea-turbo-fp8.safetensors",
  textEncoder: "qwen3vl_4b_fp8_scaled.safetensors",
  vae: "qwen_image_vae.safetensors",
} as const;

export const UPSCALE_FACTORS = [1, 1.5, 2, 3, 4] as const;

export function defaultImageSettings(generator: ImageGenerator): ImageSettings {
  const base: ImageSettings = {
    generator,
    checkpoint: "wai_illustrious_v10.safetensors",
    vae: "auto",
    unet: "anima-base-v1.0.safetensors",
    textEncoder: "qwen_3_06b_base.safetensors",
    shiftEnabled: true,
    shift: 3,
    loras: [],
    width: 768,
    height: 1152,
    batchSize: 1,
    sampler: "euler_ancestral",
    scheduler: "normal",
    steps: 15,
    cfg: 6,
    seed: null,
    clipSkip: 2,
    upscale: { enabled: true, factor: 1.5, upscaler: "4x_foolhardy_Remacri.pth", steps: 15, denoise: 0.35 },
    adetailer: false,
    adetailerHands: false,
    adetailerDenoise: 0.4,
    adetailerHandDenoise: 0.45,
    folder: "",
    promptMode: "single",
    positive: "",
    negative: DEFAULT_NEGATIVE,
    batchText: "",
  };
  if (generator === "pony") {
    return {
      ...base,
      checkpoint: "ponyDiffusionV6XL.safetensors",
      steps: 25,
      cfg: 7,
      positive: "score_9, score_8_up, score_7_up, ",
      negative: "score_4, score_5, score_6, " + DEFAULT_NEGATIVE,
    };
  }
  if (generator === "anima") {
    return { ...base, vae: "qwen_image_vae.safetensors", sampler: "euler", scheduler: "simple", steps: 25, cfg: 3.5 };
  }
  if (generator === "krea2") {
    // Turbo: 8 Schritte, CFG 1 (kein Negativ), euler/simple. Hires-Werte für den zweiten Durchgang
    // sind eine Schätzung (4 Schritte, Denoise 0.3) – auf dem Pod prüfen.
    return {
      ...base,
      ...KREA2_FILES,
      width: 896,
      height: 1152,
      sampler: "euler",
      scheduler: "simple",
      steps: 8,
      cfg: 1,
      negative: "",
      upscale: { ...base.upscale, steps: 4, denoise: 0.3 },
    };
  }
  return base;
}

/** Singularity v1.3 – im Vergleich deutlich besser als V2 (Kachel-Hintergründe) */
export const H3_DIT_DEFAULT = "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors";
export const H3_DIT_V2 = "Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors";
export const H3_DIT_EROS = "10Eros_Max_8stepTurbo_v1.0_ref2va_orthfix_int8.safetensors";
const SING_REPO = "https://huggingface.co/WarmBloodAban/Minimax-h3_Singularity/resolve/main";
/**
 * Video-Modelle der Schnellwahl im Formular: fehlende lädt ein Knopf nach, beim Umschalten kommen die
 * passenden Sampling-Werte mit (lib/h3models.ts). 10Eros-Max: Turbo eingebaut, laut Modellkarte
 * LCM / simple mit 8 Schritten.
 */
export const H3_DIT_VERSIONS = [
  { label: "v1.3", name: "Singularity v1.3", file: H3_DIT_DEFAULT, url: `${SING_REPO}/${H3_DIT_DEFAULT}`, sizeBytes: 20_967_647_456, sampling: { steps: 10, scheduler: "normal", sampler: "euler" } },
  { label: "10Eros", name: "10Eros-Max", file: H3_DIT_EROS, url: `https://huggingface.co/TenStrip/10Eros-Max/resolve/main/${H3_DIT_EROS}`, sizeBytes: 20_197_375_632, sampling: { steps: 8, scheduler: "simple", sampler: "lcm" } },
  { label: "V2", name: "Singularity V2", file: H3_DIT_V2, url: `${SING_REPO}/${H3_DIT_V2}`, sizeBytes: 20_967_647_456, sampling: { steps: 10, scheduler: "normal", sampler: "euler" } },
];
export const isSingularityV2 = (name: string) => /singularity.*v2/i.test(name);
/** Video-VAE aus dem Workflow-Export; die int8-Variante decodiert etwa doppelt so schnell */
export const H3_VAE_DEFAULT = "MiniMaxH3/minimax_h3_video_vae_fp16.safetensors";

/**
 * Gespeichertes DiT-Modell liegt nicht (mehr) auf dem Pod – z. B. V2 auf einem neuen Pod mit v1.3:
 * das Standardmodell nehmen, sonst ein anderes Singularity, sonst null (nichts ändern).
 */
export function h3DitFallback(current: string, available: string[]): string | null {
  if (!available.length || available.includes(current)) return null;
  if (available.includes(H3_DIT_DEFAULT)) return H3_DIT_DEFAULT;
  return available.find((u) => /singularity/i.test(u)) ?? null;
}

export function defaultH3Settings(): H3Settings {
  return {
    mode: "REF2VA",
    duration: 10,
    width: 1024,
    height: 768,
    frameRate: 24,
    steps: 10,
    scheduler: "normal",
    sampler: "euler",
    seed: null,
    ditModel: H3_DIT_DEFAULT,
    audioCut: AUDIO_CUT_DEFAULT,
    textEncoder: "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors",
    loras: [],
    interpolation: true,
    livePreview: true,
    quality: 26,
    videoCodec: "H.264",
    promptInput: "blocks",
    blocks: emptyBlocks(),
    fullPrompt: "",
    noDialogue: true,
    refs: [],
    clipName: "",
  };
}

/**
 * Wie „Native (ShortEdge 768px)“ im DaSiWa-Director: kurze Seite 768, lange Seite nach
 * Seitenverhältnis auf das 32-px-Raster von H3 gerundet (js/minimax_h3_director.js, resolveCanvas).
 */
export const H3_RESOLUTIONS = [
  { label: "16:9 quer", width: 1376, height: 768 },
  { label: "4:3 quer", width: 1024, height: 768 },
  { label: "3:2 quer", width: 1152, height: 768 },
  { label: "1:1", width: 768, height: 768 },
  { label: "9:16 hoch", width: 768, height: 1376 },
  { label: "3:4 hoch", width: 768, height: 1024 },
] as const;

/**
 * Bild-Modus (Thumbnails): nativ 1080p – kurze Seite 1088, weil H3 im 32-px-Raster rechnet
 * (1080 ist kein Vielfaches von 32).
 */
export const H3_STILL_RESOLUTIONS = [
  { label: "1080p 16:9", width: 1920, height: 1088 },
  { label: "1080p 9:16", width: 1088, height: 1920 },
  { label: "1080p 4:3", width: 1440, height: 1088 },
  { label: "1080p 1:1", width: 1088, height: 1088 },
] as const;
export const H3_STILL_DEFAULT = H3_STILL_RESOLUTIONS[0];

export const ANIMA_TURBO = "anima-turbo-v1.2.safetensors";
/** Datei, die pod/setup.sh früher für „Anima Turbo“ geladen hat (v1.0) */
export const ANIMA_TURBO_OLD = "anima_turboV10.safetensors";

/** Vordefinierte Presets (werden beim ersten Start in DATA_DIR angelegt). */
export function builtinPresets(): Record<string, ImageSettings> {
  return {
    "WAI v10": { ...defaultImageSettings("wai"), checkpoint: "wai_illustrious_v10.safetensors" },
    "WAI v17": { ...defaultImageSettings("wai"), checkpoint: "wai_illustrious_v17.safetensors" },
    "Nova 3DCG": { ...defaultImageSettings("wai"), checkpoint: "nova3DCGXL_ilV90.safetensors" },
    Pony: defaultImageSettings("pony"),
    "Aniverse Pony": { ...defaultImageSettings("pony"), checkpoint: "aniversePonyXL_v40.safetensors" },
    // Turbo v1.2, laut Modellseite: 8 Schritte, CFG 1, Euler. CFG 1 = ein Modell-Durchlauf pro Schritt statt zwei
    "Anima Turbo": (() => {
      const a = defaultImageSettings("anima");
      return { ...a, unet: ANIMA_TURBO, steps: 8, cfg: 1, upscale: { ...a.upscale, steps: 6 } };
    })(),
  };
}
