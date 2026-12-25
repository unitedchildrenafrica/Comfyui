import template from "@/workflows/MiniMaxH3WF.json";
import {
  type H3AFile,
  type H3AnimateSettings,
  H3A_LORAS,
  H3A_MAX_LORAS,
  H3A_MAX_SECONDS,
  H3A_MIN_SECONDS,
  H3A_MODELS,
  H3A_UNET,
  activeH3ALoras,
  defaultH3AnimateSettings,
  h3aLoraFolder,
  h3aLoraOnPod,
  h3aOutSize,
  h3aSize,
  isH3Lora,
  safeH3AName,
  toH3Settings,
} from "../animateH3";
import { SHIFT_CLASS, buildWorkflow } from "../builders/h3";
import type { ApiWorkflow } from "../builders/common";
import { H3_DIT_EROS } from "../defaults";
import { HD_DENOISE, HD_UPSCALER, HD_UPSCALE_NODE, hdScale, pickUpscaleModel } from "../hd";
import { findAvailable } from "../notes";
import { comboValues, getNodeInfo, queuePrompt } from "./comfy";
import { getClientId, registerPromptNodes } from "./events";
import { currentPod, serverMode, withRole } from "./podLink";
import { ensureRefsOnPod } from "./refs";
import { saveJob } from "./store";
import { randomSeed } from "./submit";

/** Fehler in den Eingaben – die Route antwortet mit 400 und dem Text */
export class AnimateInputError extends Error {}

/** Befehl auf dem Pod, der ComfyUI und die Node-Pakete aktualisiert */
export const RELOAD_NODES = "bash /workspace/setup.sh video";

export interface AnimateH3File extends Pick<H3AFile, "filename" | "type" | "subfolder" | "url" | "sizeBytes" | "title"> {
  /** "extra" = nur für eine Zusatzfunktion nötig (Latent-Upscaler für 1080p) – hält den Start nicht auf */
  kind: "model" | "lora" | "extra";
}

export interface AnimateH3Status {
  /** Node-Klassen des Workflows, die auf dem Video-Pod fehlen */
  missingNodes: string[];
  /** MiniMaxH3SigmaShift vorhanden und mit den erwarteten Eingängen */
  shiftNode: boolean;
  /** Der Director bietet den Modus I2VA an */
  i2va: boolean;
  /** Modelle und Motion-LoRAs, die noch geladen werden müssen */
  missingFiles: AnimateH3File[];
  /** H3-LoRAs auf dem Pod (Ordner MiniMaxH3 bzw. bekannte Dateien) */
  loras: string[];
  /** H3-Videomodelle auf dem Pod, das Standardmodell zuerst */
  unets: string[];
  samplers: string[];
  schedulers: string[];
  /** 1080p: Hochskalier-Node (DaSiWa) vorhanden */
  hdNode: boolean;
  /** GIF: VideoHelperSuite vorhanden */
  gifNode: boolean;
  /** Probleme mit Nodes (fehlen, andere Eingänge), jeweils mit dem Befehl zum Nachladen */
  problems: string[];
  /** Nodes passen und alle Modelle sind da (Motion-LoRAs zählen nicht dazu) */
  ready: boolean;
}

const TEMPLATE_CLASSES = [...new Set(Object.values(template as unknown as ApiWorkflow).flatMap((n) => (n.class_type ? [n.class_type] : [])))];
/** Nodes, auf die der Workflow auch verzichten kann (der Builder nimmt sie dann heraus) */
const OPTIONAL = new Set(["ModelPreviewOverrideKJ", "FrameInterpolationModelLoader", "FrameInterpolate"]);
/** Eingänge, die der Builder bei diesen Nodes setzt – müssen so in /object_info stehen */
const EXPECTED_INPUTS: Record<string, string[]> = {
  [SHIFT_CLASS]: ["model", "shift_video", "shift_audio"],
  MiniMaxH3Director: ["mode", "prompt", "width", "height", "duration", "frame_rate", "timeline_data", "builder_state", "fl2va_model"],
  DaSiWa_LTX2LoraLoader: ["stack_data", "model", "clip"],
  DaSiWa_SeedControl: ["seed_value", "seed_control_state"],
  BasicScheduler: ["scheduler", "steps", "model"],
  KSamplerSelect: ["sampler_name"],
  UNETLoader: ["unet_name"],
  CLIPLoader: ["clip_name", "type"],
};

type Info = Awaited<ReturnType<typeof getNodeInfo>>;
const inputsOf = (info: Info) => new Set([...Object.keys(info?.input?.required ?? {}), ...Object.keys(info?.input?.optional ?? {})]);

async function podInfos() {
  const names = [...new Set([...TEMPLATE_CLASSES, SHIFT_CLASS, "LoraLoader", "LoraLoaderModelOnly", HD_UPSCALE_NODE, "VHS_VideoCombine", "ImageScale"])];
  return Object.fromEntries(await Promise.all(names.map(async (n) => [n, await getNodeInfo(n)] as const))) as Record<string, Info>;
}

const isH3Unet = (name: string) => /minimax|(^|[\\/_\-.])h3([\\/_\-.]|$)|eros|singularity/i.test(name);

function statusFrom(infos: Record<string, Info>): AnimateH3Status {
  const missingNodes = TEMPLATE_CLASSES.filter((n) => !infos[n] && !OPTIONAL.has(n));
  const problems: string[] = [];
  if (missingNodes.length) problems.push(`Auf dem Video-Pod fehlen Nodes: ${missingNodes.join(", ")}. Nachladen auf dem Pod: ${RELOAD_NODES}`);
  // Eingänge gegen /object_info prüfen statt sie anzunehmen
  for (const [cls, wanted] of Object.entries(EXPECTED_INPUTS)) {
    if (!infos[cls]) continue;
    const have = inputsOf(infos[cls]);
    const gone = wanted.filter((w) => !have.has(w));
    if (gone.length) problems.push(`Node ${cls} hat auf dem Pod andere Eingänge (es fehlt: ${gone.join(", ")}) – Node-Paket hat sich geändert. Aktualisieren: ${RELOAD_NODES}`);
  }
  const shiftNode = !!infos[SHIFT_CLASS] && EXPECTED_INPUTS[SHIFT_CLASS].every((i) => inputsOf(infos[SHIFT_CLASS]).has(i));
  const modes = comboValues(infos.MiniMaxH3Director ?? null, "mode");
  const i2va = modes.includes("I2VA");
  if (infos.MiniMaxH3Director && !i2va) problems.push(`Der Director auf dem Pod bietet den Modus I2VA nicht an (vorhanden: ${modes.join(", ") || "–"}). Aktualisieren: ${RELOAD_NODES}`);

  const allLoras = comboValues(infos.LoraLoader ?? infos.LoraLoaderModelOnly ?? null, "lora_name");
  const missingFiles: AnimateH3File[] = [];
  for (const f of H3A_MODELS) {
    const list = comboValues(infos[f.node] ?? null, f.field);
    if (!findAvailable(f.filename, list)) missingFiles.push({ kind: "model", filename: f.filename, type: f.type, subfolder: f.subfolder, url: f.url, sizeBytes: f.sizeBytes, title: f.title });
  }
  for (const l of H3A_LORAS)
    if (!h3aLoraOnPod(l, allLoras))
      missingFiles.push({ kind: "lora", filename: l.filename, type: "lora", subfolder: h3aLoraFolder(l), url: l.url, sizeBytes: l.sizeBytes, title: `${l.label} (H3-LoRA)` });

  // 1080p: ohne den gelernten Latent-Upscaler würde die Node nur interpolieren
  const upscalers = comboValues(infos[HD_UPSCALE_NODE] ?? null, "upscale_model");
  if (infos[HD_UPSCALE_NODE] && !findAvailable(HD_UPSCALER.filename, upscalers))
    missingFiles.push({ kind: "extra", filename: HD_UPSCALER.filename, type: "latent_upscaler", subfolder: "", url: HD_UPSCALER.url, sizeBytes: HD_UPSCALER.sizeBytes, title: "Latent-Upscaler (H3, für 1080p)" });

  const allUnets = comboValues(infos.UNETLoader ?? null, "unet_name");
  const first = findAvailable(H3A_UNET, allUnets);
  const unets = [...(first ? [first] : []), ...allUnets.filter((u) => u !== first && isH3Unet(u))];

  return {
    missingNodes,
    shiftNode,
    i2va,
    missingFiles,
    loras: allLoras.filter(isH3Lora),
    unets,
    samplers: comboValues(infos.KSamplerSelect ?? null, "sampler_name"),
    schedulers: comboValues(infos.BasicScheduler ?? null, "scheduler"),
    hdNode: !!infos[HD_UPSCALE_NODE],
    gifNode: !!infos.VHS_VideoCombine && !!infos.ImageScale,
    problems,
    ready: problems.length === 0 && !missingFiles.some((f) => f.kind === "model"),
  };
}

/** Was auf dem Video-Pod für H3-I2V da ist bzw. fehlt */
export function animateH3Status(): Promise<AnimateH3Status> {
  return withRole("video", async () => statusFrom(await podInfos()));
}

function cleanSettings(s: H3AnimateSettings): H3AnimateSettings {
  const d = defaultH3AnimateSettings();
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    image: String(s.image ?? ""),
    imageWidth: Math.round(num(s.imageWidth, 0, 20000, 0)),
    imageHeight: Math.round(num(s.imageHeight, 0, 20000, 0)),
    presetId: typeof s.presetId === "string" ? s.presetId.slice(0, 40) : null,
    prompt: String(s.prompt ?? ""),
    soundscape: String(s.soundscape ?? ""),
    wrap: s.wrap !== false,
    noDialogue: s.noDialogue !== false,
    loras: (Array.isArray(s.loras) ? s.loras : []).map((l) => ({ name: String(l.name ?? ""), strength: num(l.strength, 0, 2, 1), enabled: l.enabled !== false })),
    seconds: Math.round(num(s.seconds, H3A_MIN_SECONDS, H3A_MAX_SECONDS, d.seconds)),
    steps: Math.round(num(s.steps, 2, 30, d.steps)),
    sampler: String(s.sampler || d.sampler),
    scheduler: String(s.scheduler || d.scheduler),
    shift: s.shift !== false,
    shiftVideo: num(s.shiftVideo, 0, 100, d.shiftVideo),
    shiftAudio: num(s.shiftAudio, 0, 100, d.shiftAudio),
    model: String(s.model ?? ""),
    interpolation: s.interpolation === true,
    hd: s.hd === true,
    gif: s.gif !== false,
    gifSize: s.gifSize === "full" ? "full" : "small",
    seed: s.seed === null || s.seed === undefined || !Number.isFinite(Number(s.seed)) ? null : Number(s.seed),
    name: safeH3AName(String(s.name ?? "")),
  };
}

export interface AnimateH3Build {
  workflow: ApiWorkflow;
  settings: ReturnType<typeof toH3Settings>;
  seed: number;
  /** Abweichungen zwischen Workflow und /object_info des Pods – leer = passt */
  problems: string[];
}

/** Workflow bauen und gegen /object_info des Video-Pods prüfen (stellt nichts in die Queue) */
async function buildHere(input: H3AnimateSettings): Promise<AnimateH3Build> {
  const form = cleanSettings(input);
  if (!form.image) throw new AnimateInputError("Kein Startbild – erst ein Bild hochladen");
  const infos = await podInfos();
  const status = statusFrom(infos);
  const problems = [...status.problems];

  const unets = comboValues(infos.UNETLoader ?? null, "unet_name");
  const unet = findAvailable(form.model || H3A_UNET, unets) ?? (form.model ? null : findAvailable(H3_DIT_EROS, unets));
  if (!unet && form.model) problems.push(`Modell nicht auf dem Pod: ${form.model}`);
  const encoders = comboValues(infos.CLIPLoader ?? null, "clip_name");
  const textEncoder = findAvailable(H3A_MODELS[1].filename, encoders);
  // Fehlende Modelle – das Standard-UNet zählt nicht, wenn ein anderes H3-Modell genommen wird
  const models = status.missingFiles.filter((f) => f.kind === "model" && !(f.type === "unet" && unet));
  if (models.length) problems.push(`Modelle fehlen: ${models.map((f) => f.filename).join(", ")} – oben „Modelle laden“ tippen`);

  const active = activeH3ALoras(form.loras);
  if (active.length > H3A_MAX_LORAS) problems.push(`Höchstens ${H3A_MAX_LORAS} LoRAs gleichzeitig (der LoRA-Stack im Workflow hat ${H3A_MAX_LORAS} Plätze) – ${active.length} sind aktiv`);
  const podLoras = comboValues(infos.LoraLoader ?? infos.LoraLoaderModelOnly ?? null, "lora_name");
  const loras = form.loras.map((l) => ({ ...l, name: l.name ? (findAvailable(l.name, podLoras) ?? l.name) : l.name }));
  const gone = activeH3ALoras(loras).filter((l) => !podLoras.includes(l.name));
  if (gone.length) problems.push(`LoRA nicht auf dem Pod: ${gone.map((l) => l.name).join(", ")} – oben „Modelle laden“ tippen`);

  if (form.shift && !status.shiftNode)
    problems.push(`Die Sigma-Shift-Node (${SHIFT_CLASS}) fehlt auf dem Pod. Nachladen auf dem Pod: ${RELOAD_NODES} – oder den Schalter „Sigma-Shift“ ausschalten`);
  if (status.samplers.length && !status.samplers.includes(form.sampler)) problems.push(`Sampler „${form.sampler}“ gibt es auf dem Pod nicht`);
  if (status.schedulers.length && !status.schedulers.includes(form.scheduler)) problems.push(`Scheduler „${form.scheduler}“ gibt es auf dem Pod nicht`);

  // 1080p: zweiter Durchgang wie bei „In HD neu erstellen“ (Latent hochskalieren, ein Schritt nachschärfen)
  let hires: ReturnType<typeof toH3Settings>["hires"];
  if (form.hd) {
    if (!infos[HD_UPSCALE_NODE]) problems.push(`Für 1080p fehlt auf dem Pod die Hochskalier-Node (${HD_UPSCALE_NODE}). Nachladen auf dem Pod: ${RELOAD_NODES} – oder die Auflösung auf 768 stellen`);
    else if (status.missingFiles.some((f) => f.kind === "extra"))
      problems.push(`Für 1080p fehlt der Latent-Upscaler ${HD_UPSCALER.filename} – in „Bild animieren“ über „Modelle laden“ holen (oder auf dem Pod: ${RELOAD_NODES})`);
    else {
      const from = h3aSize(form.imageWidth, form.imageHeight);
      hires = { scale: hdScale(from, h3aOutSize(form)), upscaleModel: pickUpscaleModel(comboValues(infos[HD_UPSCALE_NODE], "upscale_model")), denoise: HD_DENOISE };
    }
  }
  if (form.gif && !status.gifNode)
    problems.push(`Für das GIF fehlt auf dem Pod VideoHelperSuite (VHS_VideoCombine). Nachladen auf dem Pod: ${RELOAD_NODES} – oder „Zusätzlich als GIF“ ausschalten`);

  const seed = form.seed ?? randomSeed();
  const settings = toH3Settings(
    { ...form, loras },
    {
      unet: unet ?? form.model ?? H3A_UNET,
      textEncoder: textEncoder ?? H3A_MODELS[1].filename,
      livePreview: !!infos.ModelPreviewOverrideKJ,
      hires,
    },
  );
  // RIFE fehlt → ohne Zwischenbilder (24 fps bleiben)
  if (settings.interpolation && !(infos.FrameInterpolate && infos.FrameInterpolationModelLoader)) settings.interpolation = false;
  const workflow = buildWorkflow({ settings, seed });
  // Jede Node-Klasse des fertigen Workflows muss der Pod kennen
  for (const [id, n] of Object.entries(workflow)) {
    const cls = n.class_type ?? "";
    const known = cls in infos ? !!infos[cls] : !!cls && !!(await getNodeInfo(cls));
    if (!known && !problems.some((p) => p.includes(cls || id))) problems.push(`Node ${id} (${cls || "ohne Klasse"}) kennt der Pod nicht. Nachladen auf dem Pod: ${RELOAD_NODES}`);
  }
  return { workflow, settings, seed, problems };
}

/** „Workflow prüfen“: API-JSON und Abweichungen zum Pod, ohne etwas zu starten */
export function checkAnimateH3(input: H3AnimateSettings): Promise<AnimateH3Build> {
  return withRole("video", () => buildHere(input));
}

/** Ein Clip = ein Job auf dem Video-Pod */
export function submitAnimateH3Job(input: H3AnimateSettings) {
  return withRole("video", async () => {
    const { workflow, settings, seed, problems } = await buildHere(input);
    if (problems.length) throw new AnimateInputError(problems.join(" · "));
    // Startbild liegt im input-Ordner – auf einem neuen Pod aus der Server-Kopie wiederherstellen
    await ensureRefsOnPod(settings.refs);
    const promptId = await queuePrompt(workflow, getClientId());
    registerPromptNodes(promptId, workflow);
    await saveJob({
      promptId,
      podId: serverMode() ? currentPod()?.id : undefined,
      kind: "video",
      generator: "h3",
      settings,
      seed,
      label: settings.clipName || "Animation (H3)",
      createdAt: Date.now(),
    });
    return { promptId, seed };
  });
}
