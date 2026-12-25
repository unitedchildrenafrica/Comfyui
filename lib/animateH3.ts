// „Bild animieren“ mit MiniMax H3 (Image-to-Video, Director-Modus I2VA) und Motion-LoRAs.
// Reine Hilfsfunktionen und Listen (Client + Server). Der Workflow selbst ist der bestehende H3-Export
// (lib/builders/h3.ts) im Modus I2VA: das Startbild ist das erste Frame (Timeline-Slot 0), dazu der
// LoRA-Stack und optional die Sigma-Shift-Node.

import { defaultH3Settings } from "./defaults";
import { HD_SHORT_DEFAULT, hdSize } from "./hd";
import { baseName, findAvailable } from "./notes";
import type { H3Settings } from "./types";
import type { ModelType } from "./modelLinks";

export const H3A_FPS = 24;
export const H3A_MIN_SECONDS = 2;
export const H3A_MAX_SECONDS = 15;
/** Unterordner für H3-Modelle und -LoRAs (loras/MiniMaxH3, diffusion_models/MiniMaxH3) */
export const H3A_FOLDER = "MiniMaxH3";
/** Der DaSiWa-LoRA-Stack im Workflow hat zehn Plätze */
export const H3A_MAX_LORAS = 10;
/** So viel soll nach einem Download mindestens frei bleiben */
export const H3A_MIN_FREE_BYTES = 20e9;

const CV = "https://civitai.red/api/download/models";
const HF = "https://huggingface.co";

/** 10Eros-Max beta7, 8-Step-Turbo eingebaut (TenStrip) – fl2va-Hybrid, darum für I2V geeignet */
export const H3A_UNET = "10Eros_Max_h3_8stepTURBO_beta7_int8HQ.safetensors";

export interface H3AFile {
  filename: string;
  type: ModelType;
  /** Unterordner im Modellordner, leer = direkt */
  subfolder: string;
  url: string;
  sizeBytes: number;
  title: string;
  /** Node und Feld, in deren Auswahl die Datei stehen muss */
  node: string;
  field: string;
}

/** Modelle, ohne die H3-I2V nicht läuft */
export const H3A_MODELS: H3AFile[] = [
  { filename: H3A_UNET, type: "unet", subfolder: H3A_FOLDER, url: `${HF}/TenStrip/10Eros-Max/resolve/main/${H3A_UNET}`, sizeBytes: 22_893_150_024, title: "10Eros-Max beta7 (8-Step-Turbo)", node: "UNETLoader", field: "unet_name" },
  { filename: "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors", type: "text_encoder", subfolder: "", url: `${HF}/sakamakismile/Qwen3-VL-32B-Heretic-MiniMax-H3-NVFP4/resolve/main/qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors`, sizeBytes: 15_683_129_587, title: "Heretic-Text-Encoder (H3)", node: "CLIPLoader", field: "clip_name" },
  { filename: "minimax_h3_video_vae_fp16.safetensors", type: "vae", subfolder: H3A_FOLDER, url: `${HF}/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_fp16.safetensors`, sizeBytes: 5_207_808_496, title: "H3-Video-VAE", node: "VAELoader", field: "vae_name" },
  { filename: "minimax_h3_audio_vae_fp32.safetensors", type: "vae", subfolder: H3A_FOLDER, url: `${HF}/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors`, sizeBytes: 605_254_808, title: "H3-Audio-VAE", node: "VAELoader", field: "vae_name" },
];

export interface H3AMotionLora {
  key: string;
  label: string;
  /** Originaldateiname von Civitai */
  filename: string;
  url: string;
  sizeBytes: number;
  /** Empfohlene Stärke laut Civitai-Seite */
  strength: number;
  /** Trigger-Wort (leer = keins trainiert) */
  trigger: string;
  /** Hinweise von der Civitai-Seite, kurz */
  note: string;
  /** Unterordner in loras/ – Standard MiniMaxH3, "" = direkt in loras/ (so legt pod/setup.sh Mystic ab) */
  folder?: string;
  /** Andere Dateinamen derselben LoRA (z. B. der Originalname von Civitai) – gelten als „ist da“ */
  aliases?: string[];
}

/**
 * Motion-LoRAs für H3-I2V. Stärke, Trigger und Hinweise stehen so auf den Civitai-Seiten (gelesen am
 * 21.12.2026). Ohne Angabe auf der Seite: 1.0 und im Hinweis vermerkt.
 */
export const H3A_LORAS: H3AMotionLora[] = [
  { key: "twerk", label: "Slop Twerk", filename: "H3_Slop_Twerk_LoRa_V0.2_epoch_6.safetensors", url: `${CV}/3283175?fileId=3167429`, sizeBytes: 310_170_000, strength: 1, trigger: "", note: "1.0 = maximales Wackeln; beim Mischen niedriger. Kein Trigger, Formulierung „twerks causing her ass to jiggle and shake“." },
  { key: "jiggle", label: "Ass Jiggle (I2V)", filename: "ass_jiggle_H3_i2v_v1.0.safetensors", url: `${CV}/3255024?fileId=3138092`, sizeBytes: 246_648_272, strength: 0.9, trigger: "", note: "0.8–1.0. Wirkt über Sätze wie „causing her buttocks to jiggle and ripple with each impact“." },
  { key: "breast", label: "Breast Play & Jiggle", filename: "breastplayjiggle_h3_v2.safetensors", url: `${CV}/3278283?fileId=3162350`, sizeBytes: 298_262_376, strength: 0.75, trigger: "", note: "0.7–0.8; bei 1.0 drohen Finger-Fehler. Kein Trigger." },
  { key: "blowjob", label: "Messy Blowjob", filename: "MessyBlowjob_v1_H3.safetensors", url: `${CV}/3399472?fileId=3289886`, sizeBytes: 310_170_072, strength: 0.8, trigger: "ME$$Y", note: "Seite: 1.0 auf dem Hybrid-Modell, auf 10Eros „wohl niedriger“ – darum 0.8. Penis muss im Startbild sein." },
  { key: "throat", label: "Throat Time", filename: "thr0at_H3_AV_v2-000100.safetensors", url: `${CV}/3399886?fileId=3290337`, sizeBytes: 149_162_048, strength: 1, trigger: "thr0at", note: "1.0. Ausführliche Prompts wirken am besten." },
  { key: "spank", label: "Icy Ass Spank", filename: "IcySlap_v1.safetensors", url: `${CV}/3290857?fileId=3175333`, sizeBytes: 155_110_280, strength: 1, trigger: "icyslap", note: "Stärke steht nicht auf der Seite (1.0 als Start). Schwerpunkt: Klatsch-Geräusch." },
  { key: "finger", label: "Fingering", filename: "h3_base_fingering_v1.1-6000.safetensors", url: `${CV}/3342542?fileId=3229287`, sizeBytes: 155_110_312, strength: 0.8, trigger: "", note: "0.8 auf 10Eros-Max (Seite). Kein Trigger. Trainiert auf: Frau liegt auf dem Rücken, Hand und Gesicht in einem Bild." },
  // Allgemeine NSFW-LoRA statt einer einzelnen Bewegung. pod/setup.sh legt sie als MysticXXXV4.safetensors direkt in loras/ ab.
  { key: "mystic", label: "Mystic XXX V4", filename: "MysticXXXV4.safetensors", url: `${CV}/3266628?fileId=3150341`, sizeBytes: 155_095_800, strength: 1, trigger: "", note: "1.0 als Start (Seite); mit anderen LoRAs zusammen niedriger. Kein Trigger – die Stellung im Prompt benennen.", folder: "", aliases: ["MysticXXX_MMH3-V4.safetensors"] },
];

/** Bekannte H3-Dateien stehen auch ohne den Ordner MiniMaxH3 in der Auswahl (Setup lädt Mystic flach) */
const KNOWN = new Set(H3A_LORAS.flatMap((l) => [l.filename, ...(l.aliases ?? [])]).map((n) => n.toLowerCase()));

/** Unterordner in loras/, in den die LoRA gehört */
export const h3aLoraFolder = (l: H3AMotionLora) => l.folder ?? H3A_FOLDER;

/** Name, unter dem der Pod die LoRA führt (auch unter einem anderen ihrer Dateinamen), sonst null */
export function h3aLoraOnPod(l: H3AMotionLora, available: string[]): string | null {
  for (const n of [l.filename, ...(l.aliases ?? [])]) {
    const hit = findAvailable(n, available);
    if (hit) return hit;
  }
  return null;
}

/** Nur H3-LoRAs anbieten: Ordner loras/MiniMaxH3/ oder eine der bekannten H3-Dateien */
export function isH3Lora(name: string): boolean {
  const folders = name.split(/[\\/]/).slice(0, -1);
  return folders.some((f) => f.toLowerCase() === H3A_FOLDER.toLowerCase()) || KNOWN.has(baseName(name).toLowerCase());
}

export interface H3AnimateLora {
  name: string;
  strength: number;
  enabled: boolean;
}

export interface H3AnimateSettings {
  image: string;
  imageWidth: number;
  imageHeight: number;
  presetId: string | null;
  /** Aktion (englisch) – mit `wrap` kommt der H3-Rahmen automatisch dazu */
  prompt: string;
  soundscape: string;
  /** H3-Rahmen um den Prompt (<Picture 1>-Zeile, integrated_multimodal_description, overall_soundscape) */
  wrap: boolean;
  noDialogue: boolean;
  loras: H3AnimateLora[];
  seconds: number;
  steps: number;
  sampler: string;
  scheduler: string;
  shift: boolean;
  shiftVideo: number;
  shiftAudio: number;
  /** UNet, leer = 10Eros-Max beta7 */
  model: string;
  /** RIFE ×2 (48 fps) – aus = genau 24 fps */
  interpolation: boolean;
  /** 1080p: zweiter Durchgang, der das fertige Latent hochskaliert und nachschärft */
  hd: boolean;
  /** Zusätzlich als GIF speichern */
  gif: boolean;
  /** GIF-Größe: klein (längere Seite 512 px, Standard) oder in voller Größe wie das Video */
  gifSize: "small" | "full";
  seed: number | null;
  name: string;
}

export function defaultH3AnimateSettings(): H3AnimateSettings {
  return {
    image: "",
    imageWidth: 0,
    imageHeight: 0,
    presetId: null,
    prompt: "",
    soundscape: "",
    wrap: true,
    noDialogue: true,
    loras: [],
    seconds: 5,
    // Turbo-Werte aus dem Auftrag: 8 Schritte, Shift 6/4, CFG 1 (der Workflow rechnet ohne CFG)
    steps: 8,
    sampler: "euler",
    scheduler: "simple",
    shift: true,
    shiftVideo: 6,
    shiftAudio: 4,
    model: "",
    interpolation: false,
    hd: false,
    gif: true,
    gifSize: "small",
    seed: null,
    name: "",
  };
}

/** Kurze Seite 768, beide Seiten durch 32 teilbar, Seitenverhältnis wie das Startbild (höchstens 2:1) */
export function h3aSize(imageWidth: number, imageHeight: number): { width: number; height: number } {
  const aspect = imageWidth > 0 && imageHeight > 0 ? Math.min(2, Math.max(0.5, imageWidth / imageHeight)) : 3 / 4;
  const long = (ratio: number) => Math.max(768, Math.round((768 * ratio) / 32) * 32);
  return aspect >= 1 ? { width: long(aspect), height: 768 } : { width: 768, height: long(1 / aspect) };
}

/** Größe des fertigen Videos: mit „1080p“ kurze Seite 1088 (32-px-Raster), sonst die Grundgröße */
export function h3aOutSize(s: Pick<H3AnimateSettings, "imageWidth" | "imageHeight" | "hd">): { width: number; height: number } {
  const base = h3aSize(s.imageWidth, s.imageHeight);
  return s.hd ? hdSize(base.width, base.height, HD_SHORT_DEFAULT) : base;
}

/** Längere Seite des kleinen GIFs – hält die Datei klein genug zum Teilen */
export const GIF_MAX_SIDE = 512;

/** GIF-Größe: längere Seite GIF_MAX_SIDE, gerade Zahlen */
export function gifSize(width: number, height: number) {
  const f = Math.min(1, GIF_MAX_SIDE / Math.max(width, height));
  const even = (v: number) => Math.max(2, Math.round((v * f) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Größe des GIFs, null = keins */
export function h3aGifSize(s: Pick<H3AnimateSettings, "imageWidth" | "imageHeight" | "hd" | "gif" | "gifSize">): { width: number; height: number } | null {
  if (!s.gif) return null;
  const out = h3aOutSize(s);
  return s.gifSize === "full" ? out : gifSize(out.width, out.height);
}

/**
 * Grobe Dateigröße des GIFs in Bytes. GIF speichert jedes Bild fast einzeln (256 Farben, kaum
 * Kompression zwischen den Bildern) – gerechnet mit rund einem halben Byte pro Bildpunkt.
 */
export function h3aGifBytes(s: Pick<H3AnimateSettings, "imageWidth" | "imageHeight" | "hd" | "gif" | "gifSize" | "seconds">): number {
  const g = h3aGifSize(s);
  return g ? Math.round(g.width * g.height * s.seconds * H3A_FPS * 0.5) : 0;
}

const NO_DIALOGUE = "No dialogue, no speech, no voices.";

/** Fertiger Prompt für den Director. Ohne Rahmen geht der Text 1:1 durch. */
export function h3aPrompt(s: Pick<H3AnimateSettings, "prompt" | "soundscape" | "wrap" | "noDialogue">): string {
  const action = s.prompt.trim();
  if (!s.wrap) return action;
  let sound = s.soundscape.trim();
  if (s.noDialogue && !/no dialogue/i.test(sound)) sound = `${sound}${sound && !/[.!?]$/.test(sound) ? "." : ""} ${NO_DIALOGUE}`.trim();
  return [
    "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
    `integrated_multimodal_description: [Shot 1] ${action}`,
    `overall_soundscape: ${sound || "Quiet room tone."}`,
  ].join("\n\n");
}

// --- Presets ---------------------------------------------------------------------------

export interface H3APreset {
  id: string;
  name: string;
  hint: string;
  /** [LoRA-Schlüssel, Stärke] */
  loras: [string, number][];
  prompt: string;
  soundscape: string;
}

const STATIC = "The camera is static, framed from the waist up.";

/** Ein Tipp = LoRA(s) + Stärke + Trigger im Prompt. Kombis mit gesenkter Stärke (Seiten: „beim Mischen niedriger“). */
export const H3A_PRESETS: H3APreset[] = [
  { id: "twerk", name: "Twerk", hint: "Bild: von hinten, Hüfte im Bild", loras: [["twerk", 1]], prompt: `The adult woman twerks, causing her ass to jiggle and shake in a steady rhythm. ${STATIC.replace("from the waist up", "close on her hips")}`, soundscape: "Soft rhythmic skin sounds, quiet room tone." },
  { id: "jiggle", name: "Ass Jiggle", hint: "Bild: rear-entry / reverse cowgirl", loras: [["jiggle", 0.9]], prompt: `Rear-entry pose. The adult woman moves back against him in a steady rhythm, causing her buttocks to jiggle and ripple with each impact. ${STATIC.replace("from the waist up", "close on her hips")}`, soundscape: "Rhythmic skin slaps, soft breathing, quiet room tone." },
  { id: "breast", name: "Breast Jiggle", hint: "Bild: frontal, Oberkörper", loras: [["breast", 0.75]], prompt: `The adult woman bounces gently in place, causing her breasts to bounce up and down. ${STATIC}`, soundscape: "Soft fabric rustle, quiet breathing, room tone." },
  { id: "blowjob", name: "Messy Blowjob", hint: "Bild: Penis muss zu sehen sein", loras: [["blowjob", 0.8]], prompt: `ME$$Y. The adult woman gives a sloppy blowjob, saliva strings and drool running down the shaft, spit bubbles at her lips. ${STATIC.replace("from the waist up", "close on her face")}`, soundscape: "Wet sloppy sucking sounds, soft muffled breathing, quiet room tone." },
  { id: "throat", name: "Throat Time", hint: "Bild: kniend, Penis im Bild", loras: [["throat", 1]], prompt: `thr0at. The adult woman takes the full length from tip to base in slow repeated strokes, lips sealed, clear spit coating the shaft. ${STATIC.replace("from the waist up", "close on her face")}`, soundscape: "Wet gulping sounds on each stroke, muffled breathing, quiet room tone." },
  { id: "spank", name: "Ass Spank", hint: "Bild: von hinten, Hand im Bild", loras: [["spank", 1]], prompt: `icyslap. A hand spanks the adult woman's ass once, firmly; her buttock ripples from the impact and settles. ${STATIC.replace("from the waist up", "close on her hips")}`, soundscape: "One sharp skin slap, a short gasp, quiet room tone." },
  { id: "finger", name: "Fingern", hint: "Bild: auf dem Rücken liegend, Hand am Schritt, Gesicht im Bild", loras: [["finger", 0.8]], prompt: "The adult woman is lying back on a bed fingering her vagina. She slides two fingers in and moves them in and out in a slow, steady rhythm, her mouth slightly open and her eyes half closed. The camera is static, medium close-up showing her face and her hand.", soundscape: "Soft wet sounds in rhythm with her fingers, gentle breathing, quiet room tone." },
  { id: "grope", name: "Brüste kneten", hint: "Bild: frontal, Oberkörper, Hände frei", loras: [], prompt: `The adult woman cups her own breasts with both hands, squeezes and kneads them slowly, pushes them together and lets them settle. ${STATIC}`, soundscape: "Soft skin sounds, quiet breathing, room tone." },
  { id: "doggy", name: "Doggy (vaginal)", hint: "Bild: von hinten, beide im Bild", loras: [["mystic", 1]], prompt: "Doggy style vaginal sex. The adult man thrusts into the adult woman's pussy from behind with hard, deep strokes; she tilts her hips back to meet each thrust and looks back over her shoulder, flushed. The camera is static, medium close-up.", soundscape: "Soft wet sounds with each deep thrust, rhythmic skin slaps, heavy breathing, quiet room tone." },
  { id: "missionary-pov", name: "Missionar POV", hint: "Bild: aus seiner Sicht, sie auf dem Rücken, Penis unten im Bild", loras: [["mystic", 1]], prompt: "Missionary position, POV from the man's perspective. The adult woman lies on her back on the bed; his penis slides in and out of her vagina at the bottom of the frame in a steady rhythm, her breasts bouncing with each thrust. His hand rests on her belly and moves up over her chest. The camera is static.", soundscape: "Strong breathing, soft wet sounds, the bed creaking faintly, quiet room tone." },
  { id: "vaginal", name: "Vaginal (allgemein)", hint: "Bild: Stellung frei, Penis und Vagina im Bild", loras: [["mystic", 1]], prompt: "Vaginal sex. The adult man's penis slides in and out of the adult woman's vagina in a steady, deep rhythm; her body rocks with each thrust and her breasts bounce. The camera is static, medium close-up.", soundscape: "Soft wet sounds, rhythmic skin slaps, heavy breathing, quiet room tone." },
  { id: "anal", name: "Anal (allgemein)", hint: "Bild: Stellung frei, Penis am Po im Bild", loras: [["mystic", 1]], prompt: "Anal sex. The adult man's penis slides slowly in and out of the adult woman's ass in a steady rhythm; her buttocks ripple with each thrust and she arches her back. The camera is static, medium close-up.", soundscape: "Soft wet sounds, slow rhythmic skin slaps, heavy breathing, quiet room tone." },
  { id: "jiggle-twerk", name: "Jiggle + Twerk", hint: "Kombi, je 0.7", loras: [["jiggle", 0.7], ["twerk", 0.7]], prompt: `The adult woman twerks, causing her ass to jiggle and shake, her buttocks rippling with each movement. ${STATIC.replace("from the waist up", "close on her hips")}`, soundscape: "Soft rhythmic skin sounds, quiet room tone." },
  { id: "blowjob-throat", name: "Blowjob + Throat", hint: "Kombi, je 0.7", loras: [["blowjob", 0.7], ["throat", 0.7]], prompt: `ME$$Y thr0at. The adult woman gives a sloppy blowjob and takes the full length in slow repeated strokes, saliva strings and drool on the shaft. ${STATIC.replace("from the waist up", "close on her face")}`, soundscape: "Wet sloppy sucking and gulping sounds, muffled breathing, quiet room tone." },
];

const loraByKey = (key: string) => H3A_LORAS.find((l) => l.key === key);
const triggersOf = (p: H3APreset) => p.loras.map(([k]) => loraByKey(k)?.trigger ?? "").filter(Boolean);

/** Name der LoRA, wie der Pod sie führt (auch in einem anderen Unterordner), sonst ihr Zielordner/<Datei> */
export function loraNameOnPod(l: H3AMotionLora, available: string[]): string {
  return h3aLoraOnPod(l, available) ?? [h3aLoraFolder(l), l.filename].filter(Boolean).join("/");
}

/**
 * Preset anwenden: LoRAs und Stärken ersetzen. Der Prompt des Presets kommt, wenn das Feld leer ist
 * oder noch ein unveränderter Preset-Prompt drinsteht – eigener Text bleibt und bekommt nur die
 * fehlenden Trigger vorangestellt.
 */
export function applyH3APreset(s: H3AnimateSettings, p: H3APreset, available: string[]): H3AnimateSettings {
  const loras = p.loras.flatMap(([key, strength]) => {
    const l = loraByKey(key);
    return l ? [{ name: loraNameOnPod(l, available), strength, enabled: true }] : [];
  });
  const own = s.prompt.trim();
  const untouched = !own || H3A_PRESETS.some((x) => x.prompt === own);
  if (untouched) return { ...s, presetId: p.id, loras, prompt: p.prompt, soundscape: p.soundscape };
  const missing = triggersOf(p).filter((t) => !own.toLowerCase().includes(t.toLowerCase()));
  return { ...s, presetId: p.id, loras, prompt: missing.length ? `${missing.join(" ")}. ${own}` : own, soundscape: s.soundscape.trim() ? s.soundscape : p.soundscape };
}

export const activeH3ALoras = (loras: H3AnimateLora[]) => loras.filter((l) => l.enabled && l.name && l.strength > 0);

export function safeH3AName(name: string) {
  return name.trim().replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
}

/** Formular → Einstellungen des H3-Builders (Modus I2VA, Startbild = Slot 0) */
export function toH3Settings(
  form: H3AnimateSettings,
  pod: { unet: string; textEncoder: string; livePreview: boolean; hires?: H3Settings["hires"] },
): H3Settings {
  const gif = h3aGifSize(form);
  return {
    ...defaultH3Settings(),
    mode: "I2VA",
    duration: form.seconds,
    ...h3aSize(form.imageWidth, form.imageHeight),
    frameRate: H3A_FPS,
    steps: form.steps,
    scheduler: form.scheduler,
    sampler: form.sampler,
    seed: form.seed,
    ditModel: pod.unet,
    textEncoder: pod.textEncoder,
    loras: activeH3ALoras(form.loras).map((l) => ({ name: l.name, strength: l.strength, enabled: true })),
    interpolation: form.interpolation,
    livePreview: pod.livePreview,
    promptInput: "full",
    fullPrompt: h3aPrompt(form),
    noDialogue: form.noDialogue,
    refs: [{ kind: "image", filename: form.image }],
    clipName: form.name || "clip",
    ...(form.shift ? { sigmaShift: { video: form.shiftVideo, audio: form.shiftAudio } } : {}),
    ...(form.hd && pod.hires ? { hires: pod.hires } : {}),
    ...(gif ? { gif: form.gifSize === "full" ? {} : gif } : {}),
    animate: form,
  };
}
