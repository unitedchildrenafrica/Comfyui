import { randomInt, randomUUID } from "node:crypto";
import { parseBatch, type BatchError } from "../batch";
import { buildWorkflow as buildAnima } from "../builders/anima";
import { buildWorkflow as buildKrea2 } from "../builders/krea2";
import { krea2Problems } from "../krea2";
import { buildWorkflow as buildH3, h3PromptText } from "../builders/h3";
import { buildWorkflow as buildWai } from "../builders/wai";
import { parseVideoBatch, settingsForItem } from "../h3batch";
import { cleanLibrary } from "../refLibrary";
import type { BatchRecord, H3Settings, ImageSettings, JobRecord, PromptItem } from "../types";
import { type DetailerOptions, type InputSpec, adetailerWanted } from "../builders/detailer";
import { ComfyPromptError, ComfyUnavailableError, comboValues, getNodeInfo, nodeExists, queuePrompt } from "./comfy";
import { getClientId, registerPromptNodes } from "./events";
import { ensureRefsOnPod } from "./refs";
import { refLimitError } from "../h3refs";
import { getAppSettings, saveBatch, saveJob } from "./store";
import { currentPod, getPods, podFor, serverMode, withPod, withRole } from "./podLink";
import { type PodRole, leastLoaded, spreadPods } from "../podRoles";
import { getQueue } from "./history";
import { HD_DENOISE, HD_FOLDER, HD_UPSCALE_NODE, type HdMethod, hdPlan, hdScale, hdSettings, pickUpscaleModel } from "../hd";
import { type ModelLists, jobFolder, remapJobModels, uniqueModels } from "../restore";
import { cleanFolder } from "../builders/common";
import type { ModelType } from "../modelLinks";
import { baseName } from "../notes";
import { findLink, getModelLinks } from "./modelRegistry";

/** Pod, auf dem gerade eingereiht wird (Server-Modus) */
const podHere = () => (serverMode() ? currentPod()?.id : undefined);

export class BatchParseError extends Error {
  constructor(public errors: BatchError[]) {
    super(`${errors.length} fehlerhafte Prompt-Blöcke`);
  }
}

export function randomSeed() {
  return randomInt(0, 2 ** 32);
}

export function promptItems(s: ImageSettings, defaultNegative: string): PromptItem[] {
  // Krea 2: kein Negativ (CFG 1) – negative:-Zeilen im Batch werden ignoriert
  const noNegative = s.generator === "krea2";
  if (s.promptMode === "batch") {
    const { items, errors } = parseBatch(s.batchText, noNegative ? "" : s.negative.trim() || defaultNegative, { ignoreNegative: noNegative });
    if (errors.length) throw new BatchParseError(errors);
    if (!items.length) throw new BatchParseError([{ block: 0, message: "Keine Prompts gefunden" }]);
    return items;
  }
  if (!s.positive.trim()) throw new BatchParseError([{ block: 0, message: "Positiver Prompt ist leer" }]);
  return [{ positive: s.positive.trim(), negative: noNegative ? "" : s.negative.trim() || defaultNegative, name: "bild" }];
}

export interface SubmitResult {
  batchId: string;
  promptIds: string[];
  seeds: number[];
  failed: { name: string; error: string; node_errors?: unknown }[];
  /** „Auf beide Pods verteilen“: wie viele Jobs auf welchem Pod gelandet sind und welcher Pod warum ausfiel */
  spread?: { pods: { id: string; jobs: number }[]; skipped: { id: string; reason: string }[] };
}

// --- Auf mehrere Pods verteilen ---------------------------------------------------------------

/** Ein Pod, der Jobs dieses Batches bekommt, samt dem, was vorab von ihm geholt wurde */
interface Lane<P> {
  podId: string | null | undefined;
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  prep: P;
  /** Jobs, die schon vorher in seiner Warteschlange standen */
  load: number;
  /** Jobs aus diesem Batch */
  queued: number;
  /** fiel beim ersten Job aus (Grund) */
  dead?: string;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Beim Verteilen konnte kein einziger Pod den Batch annehmen */
export class SpreadError extends Error {
  constructor(public skipped: { id: string; reason: string }[]) {
    super(`Kein Pod kann diesen Batch annehmen – ${skipped.map((s) => `${s.id}: ${s.reason}`).join("; ")}`);
  }
}

/**
 * Pods für einen Batch öffnen. Ohne „verteilen“ (oder im Pod-Modus) genau einer – der Pod der Rolle,
 * wie bisher. Mit „verteilen“ alle passenden Pods; prepare(strict) läuft je Pod in dessen Kontext
 * (Modelle prüfen, Referenzen hochladen …). Ein Pod, bei dem das scheitert, fällt mit Grund heraus –
 * nur wenn keiner übrig bleibt, gibt es den Fehler des ersten.
 */
async function openLanes<P>(role: PodRole, spread: boolean, prepare: (strict: boolean) => Promise<P>): Promise<{ lanes: Lane<P>[]; skipped: { id: string; reason: string }[] }> {
  if (!serverMode()) return { lanes: [{ podId: undefined, run: (fn) => fn(), prep: await prepare(false), load: 0, queued: 0 }], skipped: [] };
  const ids = spread ? spreadPods(getPods(), role) : [];
  if (ids.length < 2) {
    const id = podFor(role)?.id ?? null;
    const run: Lane<P>["run"] = (fn) => withPod(id, fn);
    return { lanes: [{ podId: id, run, prep: await run(() => prepare(false)), load: 0, queued: 0 }], skipped: [] };
  }
  const queue = await getQueue().catch(() => null);
  const waiting = (id: string) => (queue ? [...queue.running, ...queue.pending].filter((e) => e.podId === id).length : 0);
  const lanes: Lane<P>[] = [];
  const skipped: { id: string; reason: string }[] = [];
  await Promise.all(
    ids.map(async (id, order) => {
      const run: Lane<P>["run"] = (fn) => withPod(id, fn);
      try {
        lanes[order] = { podId: id, run, prep: await run(() => prepare(true)), load: waiting(id), queued: 0 };
      } catch (err) {
        skipped.push({ id, reason: errorText(err) });
      }
    }),
  );
  const open = lanes.filter(Boolean);
  if (!open.length) throw new SpreadError(skipped.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)));
  return { lanes: open, skipped };
}

/**
 * Jobs der Reihe nach einreihen, jeden auf dem Pod mit der kürzesten Schlange. Lehnt ein Pod gleich
 * seinen ersten Job ab (Modell fehlt, nicht erreichbar), fällt er heraus und der Job geht an den
 * nächsten. Scheitert schon der allererste Job überall, scheitern alle → Fehler (wie ohne Verteilen).
 */
async function queueOnLanes<P>(lanes: Lane<P>[], names: string[], result: SubmitResult, each: (index: number, lane: Lane<P>) => Promise<void>) {
  for (let index = 0; index < names.length; index++) {
    for (;;) {
      const lane = leastLoaded(lanes)!;
      try {
        await lane.run(() => each(index, lane));
        lane.queued++;
        break;
      } catch (err) {
        const rejected = err instanceof ComfyPromptError || err instanceof ComfyUnavailableError;
        if (rejected && lane.queued === 0 && lanes.filter((l) => !l.dead).length > 1) {
          lane.dead = errorText(err);
          continue;
        }
        if (index === 0) throw err;
        result.failed.push({ name: names[index], error: errorText(err), node_errors: err instanceof ComfyPromptError ? err.details.node_errors : undefined });
        break;
      }
    }
  }
}

export interface SpreadCheck {
  id: string;
  ok: boolean;
  /** warum der Pod nichts bekäme */
  reason?: string;
  /** Jobs, die schon in seiner Warteschlange stehen */
  waiting: number;
  /** Dateien, die dem Pod fehlen – mit gemerktem Link per Tipp nachladbar */
  missing?: { name: string; type: ModelType; filename: string; url?: string; title?: string }[];
}

/**
 * Vor dem Start: Welche Pods könnten diesen Batch annehmen? Prüft je Pod Erreichbarkeit und die
 * Modelle/LoRAs der Einstellungen – dasselbe, was beim Abschicken entscheidet, wer Jobs bekommt.
 */
export async function spreadCheck(kind: "image" | "video", settings: ImageSettings | H3Settings): Promise<SpreadCheck[]> {
  if (!serverMode()) return [];
  const ids = spreadPods(getPods(), kind === "video" ? "video" : "bild");
  const [queue, links] = await Promise.all([getQueue().catch(() => null), getModelLinks().catch(() => ({}))]);
  return Promise.all(
    ids.map(async (id): Promise<SpreadCheck> => {
      const waiting = queue ? [...queue.running, ...queue.pending].filter((e) => e.podId === id).length : 0;
      try {
        const missing = await withPod(id, async () => {
          const lists = kind === "video" ? await videoListsHere() : await imageListsHere();
          if (kind === "video" && !lists.video.unet?.length) throw new ComfyUnavailableError(undefined, "Pod antwortet nicht oder hat keine Video-Modelle");
          return remapJobModels({ kind, settings } as JobRecord & { settings: ImageSettings | H3Settings }, lists).missing;
        });
        if (!missing.length) return { id, ok: true, waiting };
        const files = missing.map((m) => {
          const link = findLink(links, m.name);
          return { name: m.name, type: m.type, filename: link?.filename ?? baseName(m.name), ...(link ? { url: link.url, title: link.title } : {}) };
        });
        return { id, ok: false, reason: missingText(missing), waiting, missing: files };
      } catch (err) {
        return { id, ok: false, reason: errorText(err), waiting };
      }
    }),
  );
}

function spreadSummary<P>(lanes: Lane<P>[], skipped: { id: string; reason: string }[]): SubmitResult["spread"] {
  return {
    pods: lanes.filter((l) => l.queued > 0).map((l) => ({ id: String(l.podId), jobs: l.queued })),
    skipped: [...skipped, ...lanes.filter((l) => l.dead).map((l) => ({ id: String(l.podId), reason: l.dead! }))],
  };
}

const missingText = (missing: { name: string }[]) => `Modell fehlt auf diesem Pod: ${uniqueModels(missing as Parameters<typeof uniqueModels>[0]).map((m) => m.name).join(", ")}`;

/**
 * Stellt ALLE Blöcke sofort serverseitig in die ComfyUI-Queue. Dadurch läuft der
 * Batch weiter, auch wenn das Handy gesperrt oder der Tab zu ist.
 * spread: Batch auf alle passenden Pods verteilen (Server-Modus, ab zwei Pods) statt nur auf den Bild-Pod.
 */
export function submitImageJobs(input: ImageSettings, opts: { spread?: boolean } = {}): Promise<SubmitResult> {
  return submitImageJobsOn(input, !!opts.spread);
}

export class PreflightError extends Error {
  constructor(public problems: string[]) {
    super(problems.join(" · "));
  }
}

/** Krea 2: Dateien, CLIPLoader-Typ „krea2“ und LoraLoaderModelOnly vor dem Start prüfen. */
async function assertKrea2Ready(s: ImageSettings) {
  const [unet, clip, vae, modelOnly] = await Promise.all(["UNETLoader", "CLIPLoader", "VAELoader", "LoraLoaderModelOnly"].map((n) => getNodeInfo(n)));
  const problems = krea2Problems(s, {
    unets: comboValues(unet, "unet_name"),
    clips: comboValues(clip, "clip_name"),
    vaes: comboValues(vae, "vae_name"),
    clipTypes: comboValues(clip, "type"),
    modelOnlyLoras: !!modelOnly,
  });
  if (problems.length) throw new PreflightError(problems);
}

/** Modelllisten des Pods im aktuellen Kontext (was Bild-Jobs brauchen) */
export async function imageListsHere(): Promise<ModelLists> {
  const [ckpt, lora, vae, up, unet, clip] = await Promise.all(["CheckpointLoaderSimple", "LoraLoader", "VAELoader", "UpscaleModelLoader", "UNETLoader", "CLIPLoader"].map((n) => getNodeInfo(n)));
  if (!ckpt && !unet) throw new ComfyUnavailableError(undefined, "Pod antwortet nicht");
  return {
    bild: {
      checkpoint: comboValues(ckpt, "ckpt_name"),
      lora: comboValues(lora, "lora_name"),
      vae: comboValues(vae, "vae_name"),
      upscaler: comboValues(up, "model_name"),
      unet: comboValues(unet, "unet_name"),
      text_encoder: comboValues(clip, "clip_name"),
    },
    video: {},
  };
}

async function submitImageJobsOn(input: ImageSettings, spread: boolean): Promise<SubmitResult> {
  const app = await getAppSettings();
  // Ordnername gleich so merken, wie er auf der Platte heißt (Leerzeichen, Klammern … werden umgeschrieben)
  const base = { ...input, folder: cleanFolder(input.folder) || cleanFolder(app.folders[input.generator]) || input.generator };
  const items = promptItems(base, app.defaultNegative);
  const clientId = getClientId();

  // Je Pod: Modelle (beim Verteilen geprüft und auf dessen Dateinamen umgestellt), Shift-Node, ADetailer
  const { lanes, skipped } = await openLanes("bild", spread && items.length > 1, async (strict) => {
    let settings = base;
    if (strict) {
      const r = remapJobModels({ kind: "image", settings: base } as JobRecord & { settings: ImageSettings }, await imageListsHere());
      if (r.missing.length) throw new Error(missingText(r.missing));
      settings = r.settings;
    }
    const shiftNode = await imageShiftNode(settings);
    if (settings.generator === "krea2") await assertKrea2Ready(settings);
    const detailer = await imageDetailer(settings);
    return { settings, shiftNode, detailer };
  });

  const batchId = randomUUID().replace(/-/g, "").slice(0, 16);
  const result: SubmitResult = { batchId, promptIds: [], seeds: [], failed: [] };

  await queueOnLanes(lanes, items.map((p) => p.name), result, async (index, lane) => {
    const prompt = items[index];
    const { settings, shiftNode, detailer } = lane.prep;
    const seed = settings.seed ?? randomSeed();
    const input = { settings, prompt, seed };
    const wf =
      settings.generator === "krea2"
        ? buildKrea2(input)
        : settings.generator === "anima"
          ? buildAnima(input, { shiftNode, detailer })
          : buildWai(input, { detailer });
    const promptId = await queuePrompt(wf, clientId);
    registerPromptNodes(promptId, wf);
    result.promptIds.push(promptId);
    result.seeds.push(seed);
    const job: JobRecord = {
      promptId,
      podId: podHere(),
      kind: "image",
      generator: settings.generator,
      // Den Prompt hat jeder Job selbst – den ganzen Batch-Text nicht in jede Job-Datei kopieren
      // (200 Prompts × 200 Jobs wären sonst Dutzende MB pro Batch)
      settings: { ...settings, batchText: "" },
      prompt,
      seed,
      batchId: items.length > 1 ? batchId : undefined,
      index,
      label: prompt.name,
      createdAt: Date.now(),
    };
    await saveJob(job);
  });

  if (items.length > 1) {
    await saveBatch({
      id: batchId,
      generator: base.generator,
      promptIds: result.promptIds,
      total: items.length,
      createdAt: Date.now(),
    });
  }
  if (lanes.length + skipped.length > 1) result.spread = spreadSummary(lanes, skipped);
  return result;
}

export function submitVideoJob(input: H3Settings) {
  // Videos auf den Video-Pod (bei nur einem Pod: der eine)
  return withRole("video", () => submitVideoJobHere(input));
}

async function submitVideoJobHere(input: H3Settings) {
  // Tabs und Bibliothek werden nur zum Abschicken mitgeschickt – im Job nur die tatsächlich benutzten Refs
  const { refTabs: _t, refExtra: _e, refLibrary: _l, refPick: _p, refSource: _s, ...settings } = input;
  await ensureRefsOnPod(settings.refs ?? []);
  const seed = settings.seed ?? randomSeed();
  const wf = buildH3({ settings, seed });
  const promptId = await queuePrompt(wf, getClientId());
  registerPromptNodes(promptId, wf);
  const text = h3PromptText(settings);
  await saveJob({
    promptId,
    podId: podHere(),
    kind: settings.still ? "image" : "video",
    generator: "h3",
    settings,
    seed,
    label: settings.clipName?.trim() || (settings.blocks.summary || text).slice(0, 60) || "Video",
    createdAt: Date.now(),
  });
  return { promptId, seed };
}

/**
 * Video-Batch: jeder Prompt ein eigener Job, alle sofort in die ComfyUI-Queue. Läuft weiter,
 * auch wenn das Handy gesperrt ist. Alle Clips teilen die Einstellungen; die Referenzen kommen aus
 * dem Ref-Tab des Clips („Ref-Tab 3“ über „Clip 35“), sonst aus dem gewählten Tab.
 */
export function submitVideoBatch(settings: H3Settings, opts: { spread?: boolean } = {}): Promise<SubmitResult> {
  return submitVideoBatchOn(settings, !!opts.spread);
}

async function submitVideoBatchOn(settings: H3Settings, spread: boolean): Promise<SubmitResult> {
  const { items, errors } = parseVideoBatch(settings.batchText ?? "", {
    mode: settings.mode,
    noDialogue: settings.noDialogue,
    tabs: settings.refTabs,
    extra: settings.refExtra,
    defaultTab: settings.refTab,
    library: cleanLibrary(settings.refLibrary) ?? undefined,
    pick: settings.refPick,
    source: settings.refSource,
  });
  if (errors.length) throw new BatchParseError(errors);
  if (!items.length) throw new BatchParseError([{ block: 0, message: "Keine Prompts gefunden" }]);
  const limit = settings.refTabs ? null : refLimitError(settings.refs ?? []);
  if (limit) throw new BatchParseError([{ block: 0, message: limit }]);
  const clientId = getClientId();

  // Je Pod: Modelle (beim Verteilen geprüft – ein fehlendes LoRA fiele sonst erst beim Rechnen auf)
  // und die Refs aller benutzten Tabs vorab hochladen – fehlt eine, startet gar nichts (statt nachts abzubrechen)
  const { lanes, skipped } = await openLanes("video", spread && items.length > 1, async (strict) => {
    let base = settings;
    if (strict) {
      const lists = await videoListsHere();
      if (!lists.video.unet?.length) throw new ComfyUnavailableError(undefined, "Pod antwortet nicht oder hat keine Video-Modelle");
      const r = remapJobModels({ kind: "video", settings } as JobRecord & { settings: H3Settings }, lists);
      if (r.missing.length) throw new Error(missingText(r.missing));
      base = r.settings;
    }
    await ensureRefsOnPod(items.flatMap((it) => it.refs ?? settings.refs ?? []));
    return { settings: base };
  });

  const batchId = randomUUID().replace(/-/g, "").slice(0, 16);
  const result: SubmitResult = { batchId, promptIds: [], seeds: [], failed: [] };
  const nameOf = (index: number) => items[index].name || `Clip ${index + 1}`;

  await queueOnLanes(lanes, items.map((_, i) => nameOf(i)), result, async (index, lane) => {
    const item = items[index];
    const itemSettings = settingsForItem(lane.prep.settings, item);
    const seed = settings.seed ?? randomSeed();
    const wf = buildH3({ settings: itemSettings, seed });
    const promptId = await queuePrompt(wf, clientId);
    registerPromptNodes(promptId, wf);
    result.promptIds.push(promptId);
    result.seeds.push(seed);
    await saveJob({
      promptId,
      podId: podHere(),
      kind: itemSettings.still ? "image" : "video",
      generator: "h3",
      settings: itemSettings,
      seed,
      batchId: items.length > 1 ? batchId : undefined,
      index,
      label: item.name || item.preview.slice(0, 60) || nameOf(index),
      createdAt: Date.now(),
    });
  });

  if (items.length > 1) {
    await saveBatch({ id: batchId, generator: "h3", promptIds: result.promptIds, total: items.length, createdAt: Date.now() });
  }
  if (lanes.length + skipped.length > 1) result.spread = spreadSummary(lanes, skipped);
  return result;
}

async function imageShiftNode(s: ImageSettings): Promise<"ModelSamplingAuraFlow" | "ModelSamplingSD3" | null> {
  if (s.generator !== "anima" || !s.shiftEnabled) return null;
  if (await nodeExists("ModelSamplingAuraFlow")) return "ModelSamplingAuraFlow";
  if (await nodeExists("ModelSamplingSD3")) return "ModelSamplingSD3";
  return null;
}

const imageDetailer = (s: ImageSettings) => (s.generator !== "krea2" && adetailerWanted(s) ? detailerOptions(s) : Promise.resolve(undefined));

/**
 * „Gelöschte Sets neu generieren“: Jobs mit ihren gespeicherten Einstellungen, Prompts und Seeds
 * erneut einreihen – gleiche Ordner und Dateinamen. Jede Gruppe (= ein altes Set) wird ein neuer
 * Batch. Fehlen Modelle auf dem Pod, wird die Gruppe übersprungen statt halb gestartet.
 */
export async function resubmitJobs(groups: JobRecord[][], lists: ModelLists): Promise<SubmitResult> {
  const result: SubmitResult = { batchId: "", promptIds: [], seeds: [], failed: [] };
  const clientId = getClientId();
  for (const group of groups) {
    if (!group.length) continue;
    const role = group[0].kind === "video" ? "video" : "bild";
    const name = group.length > 1 ? `${jobFolder(group[0])} (${group.length} Jobs)` : group[0].label;
    try {
      const batchId = await withRole(role, () => resubmitGroup(group, lists, clientId, result));
      if (groups.length === 1 && batchId) result.batchId = batchId;
    } catch (err) {
      result.failed.push({
        name,
        error: err instanceof Error ? err.message : String(err),
        node_errors: err instanceof ComfyPromptError ? err.details.node_errors : undefined,
      });
    }
  }
  return result;
}

async function resubmitGroup(group: JobRecord[], lists: ModelLists, clientId: string, result: SubmitResult): Promise<string | null> {
  // Animationen (Wan) kommen hier nicht an (siehe jobSummaries) – nur Bild- und H3-Jobs
  if (group.some((j) => j.generator === "wan")) throw new Error("Animationen lassen sich nicht neu generieren");
  const remapped = group.map((job) => ({ job, ...remapJobModels(job as JobRecord & { settings: ImageSettings | H3Settings }, lists) }));
  const missing = uniqueModels(remapped.flatMap((r) => r.missing));
  if (missing.length) throw new Error(`Modell fehlt auf dem Pod: ${missing.map((m) => m.name).join(", ")}`);

  const batchId = group.length > 1 ? randomUUID().replace(/-/g, "").slice(0, 16) : undefined;
  // H3 im Bild-Modus hat kind "image" – entscheidend ist der Generator
  const kind = group[0].generator === "h3" ? "video" : "image";
  // Bild: Shift-Node und ADetailer einmal pro Set vom Pod holen (Einstellungen sind im Set gleich)
  const first = remapped[0].settings;
  const shiftNode = kind === "image" ? await imageShiftNode(first as ImageSettings) : null;
  if (kind === "image" && (first as ImageSettings).generator === "krea2") await assertKrea2Ready(first as ImageSettings);
  const detailer = kind === "image" ? await imageDetailer(first as ImageSettings) : undefined;
  if (kind === "video") await ensureRefsOnPod(remapped.flatMap((r) => (r.settings as H3Settings).refs ?? []));

  const ids: string[] = [];
  for (const [index, { job, settings }] of remapped.entries()) {
    let wf;
    if (kind === "video") wf = buildH3({ settings: settings as H3Settings, seed: job.seed, ...hdBuild(job) });
    else {
      const s = settings as ImageSettings;
      const prompt = job.prompt ?? { positive: s.positive, negative: s.negative, name: job.label || "bild" };
      const input = { settings: s, prompt, seed: job.seed };
      wf =
        s.generator === "krea2"
          ? buildKrea2(input)
          : s.generator === "anima"
            ? buildAnima(input, { shiftNode, detailer })
            : buildWai(input, { detailer });
    }
    try {
      const promptId = await queuePrompt(wf, clientId);
      registerPromptNodes(promptId, wf);
      ids.push(promptId);
      result.promptIds.push(promptId);
      result.seeds.push(job.seed);
      await saveJob({
        ...job,
        promptId,
        podId: podHere(),
        settings: kind === "image" ? { ...(settings as ImageSettings), batchText: "" } : settings,
        batchId,
        index,
        createdAt: Date.now(),
        restoredFrom: job.promptId,
      });
    } catch (err) {
      // Scheitert schon der erste Job (z. B. Modell kaputt), scheitern alle → Set abbrechen
      if (index === 0) throw err;
      result.failed.push({
        name: job.label,
        error: err instanceof Error ? err.message : String(err),
        node_errors: err instanceof ComfyPromptError ? err.details.node_errors : undefined,
      });
    }
  }
  if (batchId && ids.length) {
    await saveBatch({ id: batchId, generator: group[0].generator as BatchRecord["generator"], promptIds: ids, total: group.length, createdAt: Date.now() });
  }
  return batchId ?? null;
}

/** Modelllisten des Pods im aktuellen Kontext (nur was Video-Jobs brauchen) */
export async function videoListsHere(): Promise<ModelLists> {
  const [unet, clip, lora] = await Promise.all(["UNETLoader", "CLIPLoader", "LoraLoader"].map((n) => getNodeInfo(n)));
  return { bild: {}, video: { unet: comboValues(unet, "unet_name"), text_encoder: comboValues(clip, "clip_name"), lora: comboValues(lora, "lora_name") } };
}

/** Ausgabeordner und zweiter Durchgang eines HD-Jobs (auch beim „neu generieren“ gelöschter Sets) */
const hdBuild = (job: Pick<JobRecord, "hd">) =>
  job.hd
    ? {
        folder: HD_FOLDER,
        ...(job.hd.method === "upscale" && job.hd.scale && job.hd.upscaleModel
          ? { hires: { scale: job.hd.scale, upscaleModel: job.hd.upscaleModel, denoise: job.hd.denoise ?? HD_DENOISE } }
          : {}),
      }
    : {};

/** node_errors aus /prompt in einem Satz: „Node 9700 (Klasse): Meldung – Feld = Wert“ (höchstens zwei Nodes) */
function nodeErrorText(errors?: Record<string, unknown>): string {
  return Object.entries(errors ?? {})
    .slice(0, 2)
    .map(([id, raw]) => {
      const e = raw as { class_type?: string; errors?: { message?: string; details?: string; extra_info?: { input_name?: string; received_value?: unknown } }[] };
      const first = e.errors?.[0];
      const what = first
        ? `${first.message ?? ""}${first.extra_info?.input_name ? ` – ${first.extra_info.input_name}` : ""}${first.extra_info?.received_value !== undefined ? ` = ${JSON.stringify(first.extra_info.received_value)}` : first.details ? ` – ${first.details}` : ""}`
        : "";
      return `Node ${id}${e.class_type ? ` (${e.class_type})` : ""}${what ? `: ${what}` : ""}`;
    })
    .join("; ");
}

export interface HdResult extends SubmitResult {
  skipped: { name: string; reason: string }[];
  podId?: string;
  method: HdMethod;
  /** "upscale": womit hochskaliert wird */
  upscaleModel?: string;
}

/** Was der Pod im aktuellen Kontext für den Weg "upscale" mitbringt (null = Node fehlt) */
export async function hdUpscaleHere(): Promise<{ models: string[]; pick: string } | null> {
  const info = await getNodeInfo(HD_UPSCALE_NODE);
  if (!info) return null;
  const models = comboValues(info, "upscale_model");
  return { models, pick: pickUpscaleModel(models) };
}

/** Modelle, die den Clips auf dem Pod im aktuellen Kontext fehlen – mit der Zahl der betroffenen Clips */
export async function hdMissingHere(clips: JobRecord[]): Promise<{ name: string; type: string; clips: number }[]> {
  const lists = await videoListsHere();
  const count = new Map<string, { name: string; type: string; clips: number }>();
  for (const job of clips) {
    for (const m of remapJobModels(job as JobRecord & { settings: H3Settings }, lists).missing) {
      const k = `${m.type}|${m.name}`;
      count.set(k, { name: m.name, type: m.type, clips: (count.get(k)?.clips ?? 0) + 1 });
    }
  }
  return [...count.values()];
}

/**
 * „In HD neu erstellen“: gewählte H3-Clips mit gleichem Seed und gleichen Einstellungen noch einmal
 * einreihen – auf dem gewählten Pod (Server-Modus), Ausgabe nach „hd/…“. "upscale": gleiche Auflösung
 * plus Hochskalier-Durchgang; "direct": gleich in der hohen Auflösung. Fehlt einem Clip ein Modell
 * oder eine Referenz auf diesem Pod, wird nur er ausgelassen.
 */
export function submitHdJobs(jobs: Record<string, JobRecord | undefined>, ids: string[], shortSide: number, method: HdMethod, podId: string | null): Promise<HdResult> {
  return serverMode() ? withPod(podId, () => submitHdJobsHere(jobs, ids, shortSide, method)) : submitHdJobsHere(jobs, ids, shortSide, method);
}

async function submitHdJobsHere(jobs: Record<string, JobRecord | undefined>, ids: string[], shortSide: number, method: HdMethod): Promise<HdResult> {
  const plan = hdPlan(ids, jobs, shortSide);
  const todo = plan.filter((c) => !c.skip);
  const batchId = randomUUID().replace(/-/g, "").slice(0, 16);
  const result: HdResult = {
    batchId,
    promptIds: [],
    seeds: [],
    failed: [],
    skipped: plan.filter((c) => c.skip).map((c) => ({ name: c.label, reason: c.skip! })),
    podId: podHere(),
    method,
  };
  if (!todo.length) return result;
  const up = method === "upscale" ? await hdUpscaleHere() : null;
  if (method === "upscale" && !up) {
    throw new Error("Auf diesem Pod fehlt die Hochskalier-Node (ComfyUI-DaSiWa-Nodes zu alt). Dort setup.sh noch einmal laufen lassen – oder „Neu in voller Auflösung“ wählen.");
  }
  if (up) result.upscaleModel = up.pick;
  const lists = await videoListsHere();
  const clientId = getClientId();
  const refsDone = new Set<string>();

  for (const clip of todo) {
    const job = jobs[clip.promptId]!;
    const to = clip.to!;
    const hd: NonNullable<JobRecord["hd"]> = {
      of: job.promptId,
      method,
      ...to,
      ...(up ? { scale: hdScale(clip.from!, to), upscaleModel: up.pick, denoise: HD_DENOISE } : {}),
    };
    try {
      const { settings, missing } = remapJobModels({ ...job, settings: hdSettings(job, shortSide, method) }, lists);
      if (missing.length) throw new Error(`Modell fehlt auf diesem Pod: ${uniqueModels(missing).map((m) => m.name).join(", ")}`);
      const refs = (settings.refs ?? []).filter((r) => r.filename && !refsDone.has(r.filename));
      await ensureRefsOnPod(refs);
      for (const r of refs) refsDone.add(r.filename);
      const wf = buildH3({ settings, seed: job.seed, ...hdBuild({ hd }) });
      const promptId = await queuePrompt(wf, clientId);
      registerPromptNodes(promptId, wf);
      result.promptIds.push(promptId);
      result.seeds.push(job.seed);
      const { restoredFrom: _r, ...rest } = job;
      await saveJob({
        ...rest,
        promptId,
        podId: podHere(),
        settings,
        batchId: todo.length > 1 ? batchId : undefined,
        index: result.promptIds.length - 1,
        // in der Warteschlange vom Original unterscheidbar
        label: `${job.label} · HD`,
        createdAt: Date.now(),
        hd,
      });
    } catch (err) {
      // Pod gar nicht erreichbar: nicht für jeden Clip einzeln scheitern
      if (err instanceof ComfyUnavailableError && !result.promptIds.length) throw err;
      const nodeErrors = err instanceof ComfyPromptError ? err.details.node_errors : undefined;
      const detail = nodeErrorText(nodeErrors);
      result.failed.push({
        name: job.label,
        // „Prompt outputs failed validation“ allein sagt nichts – Node und Wert dazu
        error: `${err instanceof Error ? err.message : String(err)}${detail ? ` (${detail})` : ""}`,
        node_errors: nodeErrors,
      });
    }
  }
  // Im Server-Log nachvollziehbar (journalctl -u pod-frontend): was wohin ging und was abgelehnt wurde
  console.log(
    `[hd] ${method} ${shortSide}p → ${podHere() ?? "lokal"}: ${result.promptIds.length} eingereiht, ${result.failed.length} abgelehnt, ${result.skipped.length} ausgelassen` +
      (result.failed.length ? ` – z. B. ${result.failed[0].name}: ${result.failed[0].error}` : ""),
  );
  if (result.promptIds.length > 1) {
    await saveBatch({ id: batchId, generator: "h3", promptIds: result.promptIds, total: result.promptIds.length, createdAt: Date.now() });
  }
  return result;
}

/** ADetailer: Eingänge und Erkennungsmodelle vom Pod holen – mit klarer Meldung, wenn etwas fehlt. */
async function detailerOptions(s: ImageSettings): Promise<DetailerOptions> {
  const [face, provider] = await Promise.all([getNodeInfo("FaceDetailer"), getNodeInfo("UltralyticsDetectorProvider")]);
  if (!face || !provider) throw new Error("ADetailer: Impact Pack bzw. Impact Subpack ist auf dem Pod nicht installiert (Setup „bilder“ oder „alles“ neu laufen lassen)");
  const detectors = comboValues(provider, "model_name");
  const faceModel = detectors.find((d) => /face/i.test(d)) ?? null;
  const handModel = detectors.find((d) => /hand/i.test(d)) ?? null;
  if (s.adetailer && !faceModel) throw new Error("ADetailer: Gesichts-Erkennung (face_yolov8m.pt) fehlt auf dem Pod");
  if (s.adetailerHands && !handModel) throw new Error("ADetailer: Hand-Erkennung (hand_yolov8s.pt) fehlt auf dem Pod");
  return { spec: (face.input?.required ?? null) as InputSpec | null, faceModel, handModel };
}
