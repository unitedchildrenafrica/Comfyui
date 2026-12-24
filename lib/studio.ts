// „KI Influencer“: eigener, strikt getrennter Bereich des Portals (app/studio). Hier nur reine Logik –
// Figuren, Reel-Entwurf, Prompts, Prüfung. Getestet in tests/studio.test.ts, Speicher und Jobs in
// lib/server/studio.ts. Bilder kommen aus Krea 2 Turbo, Videos aus MiniMax H3; beide nutzen die
// vorhandenen Builder und die normale Warteschlange.

import { cleanFolder } from "./builders/common";
import { defaultH3Settings, defaultImageSettings } from "./defaults";
import { buildH3Prompt } from "./h3prompt";
import type { H3Ref, H3Settings, ImageSettings, JobRecord } from "./types";

/** Oberster Ausgabeordner des Studios – taucht in Galerie, ZIP und „Alles löschen“ des Portals nicht auf */
export const STUDIO_FOLDER = "ki-influencer";
export const isStudioFolder = (subfolder: string) => subfolder === STUDIO_FOLDER || subfolder.startsWith(`${STUDIO_FOLDER}/`);

/** Job aus diesem Bereich? (erkannt am Ausgabeordner in den Job-Einstellungen) */
export function isStudioJob(job: Pick<JobRecord, "kind" | "settings"> | null | undefined): boolean {
  if (!job?.settings) return false;
  const s = job.settings as Partial<ImageSettings> & Partial<H3Settings>;
  return isStudioFolder(String((job.kind === "image" ? s.folder : s.outFolder) ?? ""));
}

export const REEL_WIDTH = 768;
export const REEL_HEIGHT = 1344;
export const REEL_FPS = 24;
export const REEL_MIN_SECONDS = 4;
export const REEL_MAX_SECONDS = 15;
/** In den letzten Sekunden wird nicht gesprochen */
export const REEL_QUIET_SECONDS = 2;
/** So viel der Kamera-Referenz nutzt H3 */
export const CAMERA_REF_SECONDS = 5;
export const MIN_AGE = 21;

export const REEL_VIDEO_LORAS = [
  { file: "h3_realism_people.safetensors", strength: 0.7 },
  { file: "h3_realism_slider.safetensors", strength: 1 },
];
const VIDEO_TRIGGER = "r34l1sm";

/** Personentausch: länger als 5 s driftet das Ergebnis weg */
export const SWAP_MIN_SECONDS = 2;
export const SWAP_MAX_SECONDS = 5;
/** Dateiname beginnt so; die Veröffentlichung hängt noch eine Kennung an (…_pro4500_1000) */
export const SWAP_LORA = "h3_character_swap";

// --- Figuren ---------------------------------------------------------------------------

export interface FigureLora {
  file: string;
  strength: number;
}

export interface Figure {
  id: string;
  name: string;
  trigger: string;
  age: number;
  /** Aussehen (englisch), ohne Alter – das setzt figureText() immer davor */
  look: string;
  /** Wesen und Tonfall, für Captions und Sprüche */
  character: string;
  loras: FigureLora[];
  /** ElevenLabs */
  voiceId: string;
  voiceNote: string;
  bio: string;
  noGos: string;
}

const SHARED_LORAS = (own: string, ownStrength: number, skin: number): FigureLora[] => [
  { file: own, strength: ownStrength },
  { file: "look_candid.safetensors", strength: 0.7 },
  { file: "inline-skin-lora-krea-2-raw.safetensors", strength: skin },
];
const BIO = "digital creator · AI";
const NO_GOS = "Keine Nacktheit, keine echten Personen, keine Markennamen, nichts, was sie jünger wirken lässt.";

export const BUILTIN_FIGURES: Figure[] = [
  {
    id: "jade",
    name: "Jade Mori",
    trigger: "j4demori",
    age: 28,
    look: "Japanese-British woman, alternative goth style, mature defined cheekbones, warm dark brown eyes, slightly rounded nose, full lips, one small beauty mark under her left eye, black wolf cut with wispy bangs and faded cherry-red tips, defined winged eyeliner with soft black smokey eye makeup, long lashes, dark berry lipstick, small septum ring, very pale cool porcelain skin with visible pores, layered silver necklaces",
    character: "trocken und frech",
    loras: SHARED_LORAS("krea2_jade_mori.safetensors", 0.2, 0.4),
    voiceId: "",
    voiceNote: "tief, trocken, leicht rau, britisch, gelangweilt-amüsiert",
    bio: BIO,
    noGos: NO_GOS,
  },
  {
    id: "raven",
    name: "Raven Vale",
    trigger: "r4venvale",
    age: 28,
    look: "British woman, mature defined cheekbones and jawline, long sleek jet-black hair with one bold snow-white streak framing the left side of her face, green eyes, light freckles, fair skin with visible pores, thin silver necklace",
    character: "kühl und selbstsicher",
    loras: SHARED_LORAS("krea2_raven_vale.safetensors", 0.35, 0.3),
    voiceId: "",
    voiceNote: "ruhig, samtig, langsam, britisch, sehr selbstsicher",
    bio: BIO,
    noGos: NO_GOS,
  },
  {
    id: "blair",
    name: "Blair Sterling",
    trigger: "bl4irsterling",
    age: 28,
    look: "British woman, mature diamond-shaped face, defined cheekbones, upturned cat-like eyes, slim nose with a slight bump, wide full mouth, polished glam makeup with winged eyeliner and rosy-beige lipstick, very long glossy platinum-blonde hair with pastel pink dip-dyed ends, icy pale blue eyes, lightly tanned skin with visible pores, thin gold necklace",
    character: "süß, verspielt, etwas chaotisch",
    loras: SHARED_LORAS("krea2_blair_sterling.safetensors", 0.35, 0.3),
    voiceId: "",
    voiceNote: "warm, verspielt, etwas heiser, britisch, lacht beim Reden",
    bio: BIO,
    noGos: NO_GOS,
  },
];

/** „Jade Mori“ → „jade_mori“ (Kennung und Ordnername) */
export const studioSlug = (name: string) => cleanFolder(name.replace(/[\\/]+/g, " ")).toLowerCase().replace(/[^a-z0-9_-]+/g, "").replace(/^[_-]+|[_-]+$/g, "").slice(0, 40);

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return v !== null && v !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function cleanFigure(input: Partial<Figure>): Figure {
  const name = text(input.name, 60);
  return {
    id: studioSlug(text(input.id, 60) || name),
    name,
    trigger: text(input.trigger, 40).replace(/[^\w-]+/g, ""),
    age: Math.round(clamp(input.age, MIN_AGE, 80, 28)),
    look: text(input.look, 1500),
    character: text(input.character, 200),
    loras: (Array.isArray(input.loras) ? input.loras : [])
      .map((l) => ({ file: text(l?.file, 200), strength: clamp(l?.strength, 0, 2, 1) }))
      .filter((l) => l.file)
      .slice(0, 6),
    voiceId: text(input.voiceId, 60).replace(/[^\w-]+/g, ""),
    voiceNote: text(input.voiceNote, 300),
    bio: text(input.bio, 200),
    noGos: text(input.noGos, 500),
  };
}

/** Beschreibung für Prompts – Alter und „adult“ stehen immer vorn */
export const figureText = (f: Pick<Figure, "age" | "look">) => `${Math.max(MIN_AGE, f.age)}-year-old adult ${f.look}`;

// --- Reel-Entwurf ------------------------------------------------------------------------

export type SwapOrigin = "self" | "licensed" | "consent";
export const SWAP_ORIGINS: { value: SwapOrigin; label: string }[] = [
  { value: "self", label: "Selbst gedreht" },
  { value: "licensed", label: "Lizenziert" },
  { value: "consent", label: "Mit Einwilligung" },
];

/** Personentausch: eigenes Video, in dem eine Person durch die Figur ersetzt wird */
export interface SwapSource {
  /** Dateiname im input-Ordner */
  video: string;
  /** Länge der Datei in Sekunden, 0 = unbekannt */
  duration: number;
  /** ab dieser Sekunde */
  from: number;
  /** Wer ersetzt wird (englisch), z. B. „the woman in the red jacket“ */
  person: string;
  origin: SwapOrigin | "";
  /** Nachweis: Lizenz, Quelle oder wer wann zugestimmt hat */
  originNote: string;
  landscape: boolean;
}

export interface ReelDraft {
  figureId: string;
  /** Arbeitstitel (Dateiname) */
  title: string;
  place: string;
  outfit: string;
  mood: string;
  light: string;
  /** Was sie tut – leer = schaut in die Kamera */
  action: string;
  speak: boolean;
  line: string;
  sound: string;
  seconds: number;
  /** Bild- bzw. Video-Seed, null = Zufall */
  seed: number | null;
  caption: string;
  hashtags: string;
  /** Text, der im Bild stehen soll (wird beim Schneiden gesetzt, nicht gerendert) */
  overlay: string;
  /** gesetzt = Personentausch statt neuem Reel */
  swap: SwapSource | null;
}

export const defaultDraft = (figureId: string): ReelDraft => ({
  figureId,
  title: "",
  place: "",
  outfit: "",
  mood: "a dry amused look straight into the lens",
  light: "dim evening light mixed with cool shop light, slight phone flash",
  action: "",
  speak: true,
  line: "",
  sound: "distant traffic, a humming fridge, soft fabric rustle",
  seconds: 8,
  seed: null,
  caption: "",
  hashtags: "",
  overlay: "",
  swap: null,
});

export const emptySwap = (): SwapSource => ({ video: "", duration: 0, from: 0, person: "", origin: "", originNote: "", landscape: false });

const cleanSwap = (s: Partial<SwapSource>): SwapSource => ({
  video: text(s.video, 300),
  duration: clamp(s.duration, 0, 36000, 0),
  from: clamp(s.from, 0, 36000, 0),
  person: text(s.person, 200),
  origin: SWAP_ORIGINS.some((o) => o.value === s.origin) ? s.origin! : "",
  originNote: text(s.originNote, 300),
  landscape: s.landscape === true,
});

/** So viele Sekunden des Videos werden getauscht */
export const swapSeconds = (s: SwapSource, wanted: number) => Math.max(0, Math.min(SWAP_MAX_SECONDS, wanted, s.duration > 0 ? Math.floor((s.duration - s.from) * 10) / 10 : SWAP_MAX_SECONDS));

export function cleanDraft(input: Partial<ReelDraft>): ReelDraft {
  const d = defaultDraft(studioSlug(text(input.figureId, 60)));
  const swap = input.swap ? cleanSwap(input.swap) : null;
  return {
    figureId: d.figureId,
    title: text(input.title, 60),
    place: text(input.place, 300),
    outfit: text(input.outfit, 300),
    mood: text(input.mood, 200) || d.mood,
    light: text(input.light, 200) || d.light,
    action: text(input.action, 400),
    speak: input.speak !== false,
    line: text(input.line, 400),
    sound: text(input.sound, 300) || d.sound,
    seconds: Math.round(swap ? clamp(input.seconds, SWAP_MIN_SECONDS, SWAP_MAX_SECONDS, SWAP_MAX_SECONDS) : clamp(input.seconds, REEL_MIN_SECONDS, REEL_MAX_SECONDS, d.seconds)),
    seed: input.seed === null || input.seed === undefined || !Number.isFinite(Number(input.seed)) ? null : Math.abs(Math.round(Number(input.seed))),
    caption: typeof input.caption === "string" ? input.caption.trim().slice(0, 2200) : "",
    hashtags: text(input.hashtags, 300),
    overlay: text(input.overlay, 120),
    swap,
  };
}

// --- Prüfung -----------------------------------------------------------------------------

export interface ReelProblem {
  /** error = startet nicht, warn = nur Hinweis */
  level: "error" | "warn";
  code: "place" | "outfit" | "line" | "explicit" | "age" | "words" | "camera" | "motion" | "framing" | "lettering" | "tags" | "video" | "person" | "origin";
  message: string;
}

export const spokenWords = (line: string) => (line.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
/** Rund 20 Wörter in 8 Sekunden */
export const maxWords = (seconds: number) => Math.floor(seconds * 2.5);

const EXPLICIT =
  /\b(nude(?![- ](?:colou?r|lip|tone|shade|nail))|nudity|naked|nackt\w*|topless|bottomless|oben ohne|nipples?|areolas?|genitals?|pussy|vaginal?|penis|anus|sex|sexual\w*|porn\w*|nsfw|orgasm\w*|masturbat\w*|blow ?jobs?|undress\w*|strip(?:s|ping)? (?:off|down|naked)|striptease|see[- ]through|durchsichtig\w*|(?:sheer|transparent) (?:top|shirt|blouse|dress|skirt|fabric|outfit|cloth\w*))\b/i;
const YOUNG_LOOK = /\b(teens?|teenage\w*|school\w*|high[- ]school\w*|child\w*|kids?|toddlers?|underage\w*|minors?|pupils?|cheerleaders?|loli\w*|barely legal|(?:young|little) girls?|schul\w*|minderjährig\w*|(?:1\d|\d)[- ]year[- ]old)\b/i;
/** Im gesprochenen Satz sind Wörter wie „kid“ harmlos („I kid you not“) – nur Eindeutiges sperren */
const YOUNG_LINE = /\b(teens?|teenage\w*|school ?girls?|underage\w*|barely legal|(?:1\d|\d)[- ]year[- ]old)\b/i;
const CAMERA = /\b(zoom\w*|dolly\w*|push[- ]in|pull[- ]back|orbit\w*|drone|wide shot|cut to|jump cut)\b/i;
const MOTION = /\b(bounc\w*|jiggl\w*|sway\w*|heav(?:e|es|ing)|danc\w*|twerk\w*|wobbl\w*)\b/i;
const FRAMING = /\b(full[- ]body|head to toe|feet|foot|shoes?|boots?|heels?|loafers?|sneakers?|biting (?:her )?lips?|lip[- ]biting|toned stomach)\b/i;
const LETTERING = /\b(logos?|labels?|brand(?:ed|s)?|lettering|slogan|text on|printed words?)\b/i;

/** Regeln des Nutzers für Bild- und H3-Prompts */
export function reelProblems(figure: Pick<Figure, "look">, d: ReelDraft): ReelProblem[] {
  const out: ReelProblem[] = [];
  const add = (level: ReelProblem["level"], code: ReelProblem["code"], message: string) => out.push({ level, code, message });
  const swap = d.swap;
  const line = d.speak && !swap ? d.line : "";
  // Beim Tausch kommen Ort, Licht und Bewegung aus dem Video – nur Outfit und Zielperson zählen
  const visual = (swap ? [figure.look, d.outfit, swap.person] : [figure.look, d.place, d.outfit, d.mood, d.light, d.action]).join(" · ");
  const hit = (re: RegExp, s: string) => s.match(re)?.[0];

  if (swap) {
    if (!swap.video) add("error", "video", "Video fehlt");
    else if (swapSeconds(swap, SWAP_MAX_SECONDS) < SWAP_MIN_SECONDS) add("error", "video", `Ab diesem Start bleiben keine ${SWAP_MIN_SECONDS} Sekunden Video übrig`);
    if (!swap.person.trim()) add("error", "person", "Angabe fehlt, wer ersetzt wird");
    if (!swap.origin) add("error", "origin", "Herkunft des Videos fehlt");
    else if (swap.origin !== "self" && !swap.originNote.trim()) add("error", "origin", swap.origin === "licensed" ? "Nachweis fehlt: Lizenz oder Quelle" : "Nachweis fehlt: wer wann zugestimmt hat");
  } else if (!d.place.trim()) add("error", "place", "Ort fehlt");
  if (!d.outfit.trim()) add("error", "outfit", "Outfit fehlt");
  if (!swap && d.speak && !d.line.trim()) add("error", "line", "Satz fehlt – oder „Spricht“ ausschalten");

  const explicit = hit(EXPLICIT, `${visual} · ${line}`);
  if (explicit) add("error", "explicit", `„${explicit}“: Nacktheit und Sexuelles sind hier gesperrt`);
  const young = hit(YOUNG_LOOK, visual) ?? hit(YOUNG_LINE, line);
  if (young) add("error", "age", `„${young}“: Die Figuren sind eindeutig erwachsen, das passt nicht`);

  if (swap) return out;

  const words = spokenWords(line);
  if (words > maxWords(d.seconds)) add("warn", "words", `${words} Wörter in ${d.seconds} s – höchstens etwa ${maxWords(d.seconds)}, sonst wirkt es gehetzt`);
  if (/<\/?d>|\(S\d\)/i.test(`${line} ${d.action}`)) add("warn", "tags", "Sprach-Tags setzt die App selbst – nur den Satz eintragen");
  const camera = hit(CAMERA, d.action);
  if (camera) add("warn", "camera", `„${camera}“: eine durchgehende Einstellung ohne Zoom und Schnitt`);
  const motion = hit(MOTION, d.action);
  if (motion) add("warn", "motion", `„${motion}“: Bewegungswörter weglassen, der Körper soll ruhig bleiben`);
  const framing = hit(FRAMING, [d.place, d.outfit, d.mood, d.action].join(" · "));
  if (framing) add("warn", "framing", `„${framing}“ zieht das Bild auf den ganzen Körper oder verfremdet das Gesicht`);
  const lettering = hit(LETTERING, [d.place, d.outfit, d.action].join(" · "));
  if (lettering) add("warn", "lettering", `„${lettering}“: Schrift wird zu Fantasieschrift, das verrät die KI. Einfarbig ist besser`);
  return out;
}

export const reelErrors = (figure: Pick<Figure, "look">, d: ReelDraft) => reelProblems(figure, d).filter((p) => p.level === "error");

// --- Prompts und Einstellungen -------------------------------------------------------------

const end = (s: string) => s.trim().replace(/[.,;\s]+$/, "");

export function reelImagePrompt(f: Figure, d: ReelDraft): string {
  // Tausch: ruhiges Referenzbild, damit H3 nur die Figur übernimmt und keinen Hintergrund
  if (d.swap)
    return (
      `inline-skin-lora, detailed skin texture. r3alism, an amateur smartphone photo of ${f.trigger}, a ${end(figureText(f))}, ` +
      `wearing ${end(d.outfit)}, standing relaxed in front of a plain light grey wall, facing the camera, arms at her sides, calm neutral expression, framed from the thighs up, soft even daylight.`
    );
  return (
    `inline-skin-lora, detailed skin texture. r3alism, an amateur smartphone snapshot of ${f.trigger}, a ${end(figureText(f))}, ` +
    `wearing ${end(d.outfit)}, ${end(d.place)}, front camera selfie with outstretched arm from slightly above, slightly tilted phone, ` +
    `${end(d.mood)}, framed from the hips up, ${end(d.light)}.`
  );
}

export const reelName = (d: Pick<ReelDraft, "title" | "place" | "swap">) => studioSlug(d.title || d.place).slice(0, 40) || (d.swap ? "tausch" : "reel");
export const startImageFolder = (figureId: string) => `${STUDIO_FOLDER}/${figureId}/startbilder`;
export const reelFolder = (figureId: string) => `${STUDIO_FOLDER}/${figureId}/reels`;

/** Startbild: Krea 2 Turbo, 768×1344, 8 Schritte, CFG 1. LoRA-Namen setzt der Server auf die Namen des Pods um. */
export function reelImageSettings(f: Figure, d: ReelDraft, count: number): ImageSettings {
  const base = defaultImageSettings("krea2");
  return {
    ...base,
    width: REEL_WIDTH,
    height: REEL_HEIGHT,
    batchSize: Math.round(clamp(count, 1, 4, 4)),
    seed: d.seed,
    loras: f.loras.filter((l) => l.strength > 0).map((l) => ({ name: l.file, strength: l.strength, enabled: true })),
    upscale: { ...base.upscale, enabled: false },
    folder: startImageFolder(f.id),
    promptMode: "single",
    positive: reelImagePrompt(f, d),
    negative: "",
    batchText: "",
  };
}

/** Tausch: Zielperson benennen, alles andere ausdrücklich behalten – die LoRA hat kein Trigger-Wort */
export const swapVideoPrompt = (d: ReelDraft): string =>
  [
    `Replace only ${end(d.swap?.person || "the main person")} in <Video 1> with the character in <Picture 1>. ` +
      "Take face, hair, skin and outfit of the character from <Picture 1>. " +
      "Leave camera, place, light, objects and everyone else as they are in <Video 1>. " +
      "The character has the same position, size, pose and movement as the person she replaces. " +
      "The plain wall from <Picture 1> does not appear.",
    `overall_soundscape: ${end(d.sound)}. no dialogue, no speech, no voices.`,
    "non_diegetic_music: N/A",
  ].join("\n\n");

export function reelVideoPrompt(f: Figure, d: ReelDraft, opts: { cameraRef: boolean }): string {
  if (d.swap) return swapVideoPrompt(d);
  const line = end(d.line.replace(/<\/?d>|\(S\d\)|\[English\]/gi, " ").replace(/\s+/g, " "));
  const closing = /[?!]$/.test(line) ? line : `${line}.`;
  const speakEnd = d.seconds - REEL_QUIET_SECONDS;
  const action = d.action.trim() ? `${end(d.action)}. ` : "";
  const performance = d.speak
    ? `Her expression: ${end(d.mood)}. ${action}Within the first second she starts talking in a natural pace: (S1) <d>[English] ${closing}</d> ` +
      `She has finished speaking by second ${speakEnd}. In the final two seconds she stays silent with her lips closed and holds the look.`
    : `Her expression: ${end(d.mood)}. ${action}In the first second she lifts her eyes to the camera. Her lips closed the whole time, no lip movement.`;
  const camera = "One continuous handheld front-camera selfie take, constant distance, framed from the hips up, natural small phone shake.";
  const sound = `${end(d.sound)}.${d.speak ? "" : " no dialogue, no speech, no voices."}`;

  if (!opts.cameraRef)
    return [
      `${VIDEO_TRIGGER}. For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.`,
      `integrated_multimodal_description: [Shot 1] The adult woman from <Picture 1>, same face, same outfit, same place. ${camera} ${performance} Her body stays calm.`,
      `overall_soundscape: ${sound}`,
      "non_diegetic_music: N/A",
    ].join("\n\n");

  return `${VIDEO_TRIGGER}.\n\n${buildH3Prompt({
    subject_definitions: `Subject 1: the ${end(figureText(f))}, wearing ${end(d.outfit)}. Her face, hair, outfit and the place come from <Picture 1>.`,
    summary: `A casual vertical phone video of Subject 1 at this place: ${end(d.place)}.`,
    retention_analysis: "Keep person, outfit and place exactly as in <Picture 1>. <Video 1> is a reference only for the handheld phone camera feel and image quality; do not take its person, clothes, place or sound.",
    detailed_description: `[Shot 1] ${camera} ${performance} Her body stays calm.`,
    overall_soundscape: sound,
    non_diegetic_music: "N/A",
  })}`;
}

export function reelVideoSettings(f: Figure, d: ReelDraft, src: { image: string; cameraVideo?: string }): H3Settings {
  const { swap } = d;
  const cameraRef = !!src.cameraVideo && !swap;
  const refs: H3Ref[] = [{ kind: "image", filename: src.image }];
  const seconds = swap ? swapSeconds(swap, d.seconds) : Math.min(REEL_MAX_SECONDS, d.seconds);
  // Ton des Originals nie mitnehmen: Stimmen echter Personen haben hier nichts verloren
  if (swap) refs.push({ kind: "video", filename: swap.video, ...(swap.from ? { trimStart: swap.from } : {}), trimEnd: Math.round((swap.from + seconds) * 10) / 10, mediaMode: "video" });
  else if (src.cameraVideo) refs.push({ kind: "video", filename: src.cameraVideo, trimEnd: CAMERA_REF_SECONDS, mediaMode: "video" });
  return {
    ...defaultH3Settings(),
    mode: cameraRef || swap ? "REF2VA" : "I2VA",
    duration: seconds,
    width: swap?.landscape ? REEL_HEIGHT : REEL_WIDTH,
    height: swap?.landscape ? REEL_WIDTH : REEL_HEIGHT,
    frameRate: REEL_FPS,
    interpolation: false,
    seed: d.seed,
    loras: (swap ? [{ file: `${SWAP_LORA}.safetensors`, strength: 1 }] : REEL_VIDEO_LORAS).map((l) => ({ name: l.file, strength: l.strength, enabled: true })),
    promptInput: "full",
    fullPrompt: reelVideoPrompt(f, d, { cameraRef }),
    noDialogue: !d.speak || !!swap,
    refs,
    clipName: reelName(d),
    outFolder: reelFolder(f.id),
  };
}

// --- Reel (gespeichert) ----------------------------------------------------------------------

export interface StudioFile {
  filename: string;
  subfolder: string;
  /** Job der Datei: Ein neuer Pod zählt wieder ab 00001, der Name allein ist nicht eindeutig */
  promptId?: string;
}

export interface Reel {
  id: string;
  draft: ReelDraft;
  createdAt: number;
  updatedAt: number;
  imageJobs: string[];
  /** gewähltes Startbild */
  start: StudioFile | null;
  videoJobs: string[];
}

export type Verdict = "keep" | "fav" | "drop";
export const VERDICTS: Verdict[] = ["keep", "fav", "drop"];
export const fileKey = (f: StudioFile) => `${f.promptId || f.subfolder}/${f.filename}`;
/** Ein Video-Job = ein Clip. Die Job-ID bleibt, auch wenn die Kopie auf dem Server umbenannt wird. */
export const clipKey = (f: StudioFile) => f.promptId || `${f.subfolder}/${f.filename}`;
export const cleanPromptId = (v: unknown) => (typeof v === "string" && /^[\w-]{1,80}$/.test(v) ? v : undefined);

/** Caption zum Kopieren: Text, KI-Hinweis, Hashtags */
export function postText(d: Pick<ReelDraft, "caption" | "hashtags">): string {
  const tags = d.hashtags
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]+/gu, ""))
    .filter(Boolean)
    .map((t) => `#${t}`);
  return [d.caption.trim(), "AI-generated character", tags.join(" ")].filter(Boolean).join("\n\n");
}
