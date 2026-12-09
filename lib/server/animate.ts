import { randomUUID } from "node:crypto";
import {
  type AnimateSettings,
  type AnimateTemplate,
  ANIMATE_MAX_SECONDS,
  ANIMATE_MIN_SECONDS,
  ANIMATE_QUALITIES,
  RIFE_MODEL,
  NAG_DEFAULT,
  NAG_MAX,
  WAN_FILES,
  WAN_NAG_NODE,
  WAN_REQUIRED_NODES,
  activeWanLoras,
  cleanUrl,
  safeAnimateName,
} from "../animate";
import { buildWorkflow } from "../builders/wan";
import { comboValues, getNodeInfo, queuePrompt } from "./comfy";
import { getClientId, registerPromptNodes } from "./events";
import { currentPod, serverMode, withRole } from "./podLink";
import { ensureRefsOnPod } from "./refs";
import { getAnimateTemplates, saveAnimateTemplates, saveJob } from "./store";
import { randomSeed } from "./submit";

export interface AnimateStatus {
  /** Node-Klassen, die auf dem Video-Pod fehlen (z. B. VideoHelperSuite, altes ComfyUI) */
  missingNodes: string[];
  /** Modelldateien, die noch geladen werden müssen */
  missingFiles: string[];
  /** LoRAs auf dem Video-Pod (für Motion-LoRAs) */
  loras: string[];
  /** RIFE-Modell für Zwischenbilder (null = keine Interpolation möglich) */
  interpModel: string | null;
  /** WanVideoNAG (KJNodes) vorhanden – für „Mund ruhig“ */
  nag: boolean;
}

/** Was auf dem Video-Pod für „Animieren“ fehlt – Modelle laden wir bei Bedarf nach */
export function animateStatus(): Promise<AnimateStatus> {
  return withRole("video", async () => {
    const names = [...new Set<string>([...WAN_REQUIRED_NODES, "LoraLoader", "FrameInterpolationModelLoader", "FrameInterpolate", WAN_NAG_NODE])];
    const infos = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await getNodeInfo(n)] as const)));
    const missingNodes = WAN_REQUIRED_NODES.filter((n) => !infos[n]);
    const missingFiles = WAN_FILES.filter((f) => !comboValues(infos[f.node] ?? null, f.field).includes(f.filename)).map((f) => f.filename);
    const loras = comboValues(infos.LoraLoaderModelOnly ?? infos.LoraLoader ?? null, "lora_name");
    const rife = infos.FrameInterpolate ? comboValues(infos.FrameInterpolationModelLoader ?? null, "model_name") : [];
    const interpModel = rife.includes(RIFE_MODEL) ? RIFE_MODEL : (rife.find((m) => /rife/i.test(m)) ?? null);
    return { missingNodes, missingFiles, loras, interpModel, nag: !!infos[WAN_NAG_NODE] };
  });
}

function cleanSettings(s: AnimateSettings): AnimateSettings {
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    ...s,
    prompt: String(s.prompt ?? ""),
    seconds: Math.round(num(s.seconds, ANIMATE_MIN_SECONDS, ANIMATE_MAX_SECONDS, 5)),
    steps: Math.round(num(s.steps, 2, 20, 4)),
    quality: ANIMATE_QUALITIES.some((q) => q.value === s.quality) ? s.quality : "480p",
    loras: (Array.isArray(s.loras) ? s.loras : []).map((l) => ({
      high: String(l.high ?? ""),
      low: String(l.low ?? ""),
      strength: num(l.strength, 0, 2, 1),
      enabled: l.enabled !== false,
      url: cleanUrl(l.url),
    })),
    gif: s.gif !== false,
    moreMotion: s.moreMotion === true,
    interpolate: s.interpolate === true,
    interpMultiplier: 2,
    quietMouth: s.quietMouth === true,
    nagScale: num(s.nagScale, 0, NAG_MAX, NAG_DEFAULT),
    name: safeAnimateName(s.name ?? ""),
  };
}

export class AnimateInputError extends Error {}

/** Ein Clip = ein Job auf dem Video-Pod */
export function submitAnimateJob(input: AnimateSettings) {
  return withRole("video", async () => {
    const settings = cleanSettings(input);
    if (!settings.image) throw new AnimateInputError("Kein Startbild – erst ein Bild hochladen");
    const status = await animateStatus();
    if (status.missingNodes.length)
      throw new AnimateInputError(`Auf dem Pod fehlen Nodes: ${status.missingNodes.join(", ")} (ComfyUI aktualisieren bzw. Setup „video“ laufen lassen)`);
    if (status.missingFiles.length)
      throw new AnimateInputError(`Animations-Modelle fehlen noch (${status.missingFiles.length} Dateien) – oben „Modelle laden“ tippen`);
    const missingLoras = activeWanLoras(settings.loras)
      .flatMap((l) => [l.high, l.low])
      .filter((n) => n && !status.loras.includes(n));
    if (missingLoras.length) throw new AnimateInputError(`LoRA nicht auf dem Pod: ${missingLoras.join(", ")}`);

    // Startbild liegt im input-Ordner – auf einem neuen Pod aus der Server-Kopie wiederherstellen
    await ensureRefsOnPod([{ kind: "image", filename: settings.image }]);

    const seed = settings.seed ?? randomSeed();
    const date = new Date().toISOString().slice(0, 10);
    const prefix = `animieren/${date}/${settings.name || "clip"}`;
    const wf = buildWorkflow({ settings, seed, prefix, interpModel: status.interpModel, nag: status.nag });
    const promptId = await queuePrompt(wf, getClientId());
    registerPromptNodes(promptId, wf);
    await saveJob({
      promptId,
      podId: serverMode() ? currentPod()?.id : undefined,
      kind: "video",
      generator: "wan",
      settings,
      seed,
      label: settings.name || settings.templateName || "Animation",
      createdAt: Date.now(),
    });
    return { promptId, seed };
  });
}

// --- Vorlagen -------------------------------------------------------------------------

export function cleanTemplate(t: Partial<AnimateTemplate>): AnimateTemplate {
  const s = cleanSettings({ prompt: t.prompt ?? "", loras: t.loras ?? [], seconds: t.seconds ?? 5 } as AnimateSettings);
  return {
    id: typeof t.id === "string" && /^[\w-]{1,40}$/.test(t.id) ? t.id : randomUUID().slice(0, 8),
    name: String(t.name ?? "").trim().slice(0, 80) || "Neue Vorlage",
    hint: String(t.hint ?? "").trim().slice(0, 200),
    prompt: s.prompt,
    // leere Zeilen (keine Datei gewählt) nicht in der Vorlage speichern
    loras: s.loras.filter((l) => l.high || l.low),
    seconds: s.seconds,
  };
}

export async function upsertTemplate(input: Partial<AnimateTemplate>) {
  const t = cleanTemplate(input);
  const list = await getAnimateTemplates();
  const i = list.findIndex((x) => x.id === t.id);
  if (i >= 0) list[i] = t;
  else list.push(t);
  await saveAnimateTemplates(list);
  return { template: t, templates: list };
}

export async function deleteTemplate(id: string) {
  const list = (await getAnimateTemplates()).filter((t) => t.id !== id);
  await saveAnimateTemplates(list);
  return list;
}
