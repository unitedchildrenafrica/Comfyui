import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  BUILTIN_FIGURES,
  SWAP_LORA,
  type Figure,
  type Reel,
  type ReelDraft,
  type StudioFile,
  VERDICTS,
  type Verdict,
  cleanDraft,
  cleanFigure,
  cleanPromptId,
  clipKey,
  fileKey,
  isStudioFolder,
  reelErrors,
  reelImageSettings,
  reelVideoSettings,
  startImageFolder,
} from "../studio";
import type { Post } from "../studioPosts";
import type { StatRow } from "../studioStats";
import type { H3Settings, ImageSettings, JobRecord } from "../types";
import { remapJobModels } from "../restore";
import { comfyFetch } from "./comfy";
import { config } from "./config";
import { listMirrored, mirroredOwner } from "./mirror";
import { deleteFiles } from "./outputs";
import { withRole } from "./podLink";
import { saveRefCopy, uploadInput } from "./refs";
import { PreflightError, imageListsHere, submitImageJobs, submitVideoJob, videoListsHere } from "./submit";
import { resolveOutputFile } from "./zip";

// Speicher des Bereichs „KI Influencer“: DATA_DIR/studio/*.json, getrennt von allem anderen.

/** Fehlerhafte Eingabe → 400 mit lesbarer Meldung */
export class StudioError extends Error {}

export interface StudioSettings {
  /** Kamera-Referenz (Dateiname im input-Ordner), leer = Reels ohne Referenzvideo (I2VA) */
  cameraVideo: string;
}

interface Store {
  figures: Figure[];
  reels: Reel[];
  verdicts: Record<string, Verdict>;
  settings: StudioSettings;
  posts: Post[];
  stats: StatRow[];
}

const file = (name: keyof Store) => config.dataPath("studio", `${name}.json`);

export async function read<K extends keyof Store>(name: K, fallback: Store[K]): Promise<Store[K]> {
  let raw: string;
  try {
    raw = await fs.readFile(file(name), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
  // Kaputte Datei nicht still durch eine leere ersetzen – sonst wären beim nächsten Speichern alle Reels weg
  return JSON.parse(raw) as Store[K];
}

export async function write<K extends keyof Store>(name: K, data: Store[K]) {
  await fs.mkdir(path.dirname(file(name)), { recursive: true });
  const tmp = `${file(name)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 1));
  await fs.rename(tmp, file(name));
}

// Lesen–ändern–schreiben nacheinander, sonst überschreiben sich zwei schnelle Klicks
const g = globalThis as unknown as { __studioLock?: Promise<unknown> };
export function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = (g.__studioLock ?? Promise.resolve()).then(fn, fn);
  g.__studioLock = run.catch(() => {});
  return run;
}

// --- Figuren -----------------------------------------------------------------------------

export const isBuiltin = (id: string) => BUILTIN_FIGURES.some((f) => f.id === id);

/** Mitgelieferte Figuren zuerst (mit den eigenen Änderungen), danach selbst angelegte */
export async function getFigures(): Promise<Figure[]> {
  const saved = await read("figures", []);
  return [...BUILTIN_FIGURES.map((b) => saved.find((f) => f.id === b.id) ?? b), ...saved.filter((f) => !isBuiltin(f.id))];
}

export function saveFigure(input: Partial<Figure>, isNew = false): Promise<Figure> {
  return locked(async () => {
    const fig = cleanFigure(input);
    if (!fig.name || !fig.id) throw new StudioError("Name fehlt");
    if (!fig.look) throw new StudioError("Beschreibung fehlt");
    if (!fig.trigger) throw new StudioError("Trigger-Wort der LoRA fehlt");
    if (isNew && (await getFigures()).some((f) => f.id === fig.id)) throw new StudioError(`„${fig.name}“ gibt es schon`);
    const bad = reelErrors(fig, { ...cleanDraft({}), place: "x", outfit: "x", speak: false });
    if (bad.length) throw new StudioError(bad.map((p) => p.message).join(" · "));
    const saved = await read("figures", []);
    await write("figures", [...saved.filter((f) => f.id !== fig.id), fig]);
    return fig;
  });
}

/** Mitgelieferte Figur auf den Auslieferungsstand zurücksetzen bzw. eigene Figur entfernen */
export function removeFigure(id: string): Promise<void> {
  return locked(async () => {
    if (!isBuiltin(id) && (await read("reels", [])).some((r) => r.draft.figureId === id)) throw new StudioError("Zu dieser Figur gibt es noch Reels – erst die löschen");
    await write("figures", (await read("figures", [])).filter((f) => f.id !== id));
  });
}

export async function figureOf(id: string): Promise<Figure> {
  const fig = (await getFigures()).find((f) => f.id === id);
  if (!fig) throw new StudioError("Figur nicht gefunden");
  return fig;
}

// --- Reels -------------------------------------------------------------------------------

export const getReels = async (): Promise<Reel[]> => (await read("reels", [])).sort((a, b) => b.updatedAt - a.updatedAt);

async function reelOf(id: string): Promise<Reel> {
  const reel = (await read("reels", [])).find((r) => r.id === id);
  if (!reel) throw new StudioError("Reel nicht gefunden");
  return reel;
}

export function saveReel(input: { id?: string; draft: Partial<ReelDraft> }): Promise<Reel> {
  return locked(async () => {
    const draft = cleanDraft(input.draft ?? {});
    await figureOf(draft.figureId);
    const reels = await read("reels", []);
    const now = Date.now();
    const old = input.id ? reels.find((r) => r.id === input.id) : undefined;
    if (input.id && !old) throw new StudioError("Reel nicht gefunden");
    // Startbild und Clips gehören zur Figur – beim Wechsel bleibt nur der Text
    const same = old?.draft.figureId === draft.figureId;
    const reel: Reel = old
      ? { ...old, draft, updatedAt: now, ...(same ? {} : { start: null, imageJobs: [], videoJobs: [] }) }
      : { id: randomUUID().replace(/-/g, "").slice(0, 12), draft, createdAt: now, updatedAt: now, imageJobs: [], start: null, videoJobs: [] };
    await write("reels", [...reels.filter((r) => r.id !== reel.id), reel]);
    return reel;
  });
}

const patchReel = (id: string, change: (r: Reel) => Partial<Reel>) =>
  locked(async () => {
    const reels = await read("reels", []);
    const old = reels.find((r) => r.id === id);
    if (!old) throw new StudioError("Reel nicht gefunden");
    const reel = { ...old, ...change(old), updatedAt: Date.now() };
    await write("reels", reels.map((r) => (r.id === id ? reel : r)));
    return reel;
  });

/** Entwurf löschen – Bilder und Videos bleiben in der Reels-Galerie */
export const removeReel = (id: string): Promise<void> => locked(async () => write("reels", (await read("reels", [])).filter((r) => r.id !== id)));

function assertDraft(fig: Figure, draft: ReelDraft) {
  const errors = reelErrors(fig, draft);
  if (errors.length) throw new StudioError(errors.map((p) => p.message).join(" · "));
}

/** Modell- und LoRA-Namen auf die Dateinamen des Pods umstellen; Fehlendes klar nennen */
function onThisPod<T extends ImageSettings | H3Settings>(kind: JobRecord["kind"], settings: T, lists: Parameters<typeof remapJobModels>[1]): T {
  const r = remapJobModels({ kind, settings } as JobRecord & { settings: T }, lists);
  if (r.missing.length) throw new PreflightError(r.missing.map((m) => `Fehlt auf dem ${kind === "video" ? "Video" : "Bild"}-Pod: ${m.name}`));
  return r.settings;
}

export async function startImages(id: string, count: number) {
  const reel = await reelOf(id);
  const fig = await figureOf(reel.draft.figureId);
  assertDraft(fig, reel.draft);
  const settings = await withRole("bild", async () => onThisPod("image", reelImageSettings(fig, reel.draft, count), await imageListsHere()));
  const result = await submitImageJobs(settings);
  return { result, reel: await patchReel(id, (r) => ({ imageJobs: [...r.imageJobs, ...result.promptIds].slice(-40) })) };
}

export async function chooseStart(id: string, start: StudioFile | null) {
  const reel = await reelOf(id);
  if (start) {
    const folder = startImageFolder(reel.draft.figureId);
    if (start.subfolder !== folder || !resolveOutputFile(start.subfolder, start.filename)) throw new StudioError("Dieses Bild gehört nicht zu den Startbildern der Figur");
  }
  return patchReel(id, () => ({ start: start && studioFile(start) }));
}

/**
 * Pfad der Datei auf diesem Rechner, null = (noch) nicht hier. Mit Job-ID nie die gleichnamige Datei
 * eines früheren Pods; wurde die Kopie umbenannt, kommt deren Pfad.
 */
export async function locateOutput(f: StudioFile): Promise<string | null> {
  let { filename } = f;
  if (f.promptId) {
    const [own] = await listMirrored((m) => m.promptId === f.promptId && m.subfolder === f.subfolder && (m.filename === f.filename || m.podFilename === f.filename));
    if (own) filename = own.filename;
    else if (((await mirroredOwner(f)) ?? f.promptId) !== f.promptId) return null;
  }
  const abs = resolveOutputFile(f.subfolder, filename);
  return abs && (await fs.access(abs).then(() => true, () => false)) ? abs : null;
}

async function readOutput(f: StudioFile): Promise<Buffer> {
  const abs = await locateOutput(f);
  const local = abs ? await fs.readFile(abs).catch(() => null) : null;
  if (local) return local;
  // Noch nicht auf den Server kopiert → direkt vom Bild-Pod
  return withRole("bild", async () => {
    const res = await comfyFetch(`/view?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: "output" })}`, { timeoutMs: 60_000 });
    if (!res.ok) throw new StudioError("Startbild nicht gefunden – bitte ein anderes wählen");
    return Buffer.from(await res.arrayBuffer());
  });
}

export async function startVideo(id: string, opts: { useCamera?: boolean } = {}) {
  const reel = await reelOf(id);
  const fig = await figureOf(reel.draft.figureId);
  assertDraft(fig, reel.draft);
  if (!reel.start) throw new StudioError("Erst ein Startbild wählen");
  const cameraVideo = opts.useCamera === false ? "" : (await getStudioSettings()).cameraVideo;

  // Das Bild liegt im Ausgabeordner, H3 liest aus dem input-Ordner des Video-Pods
  const image = `studio_${reel.id}_${reel.start.filename.replace(/[^\w.-]+/g, "_")}`;
  const data = await readOutput(reel.start);
  await saveRefCopy(image, data);
  const settings = await withRole("video", async () => {
    await uploadInput(image, data);
    const lists = await videoListsHere();
    const s = reelVideoSettings(fig, reel.draft, { image, cameraVideo: cameraVideo || undefined });
    if (reel.draft.swap) {
      const lora = lists.video.lora?.find((n) => n.split(/[\\/]/).pop()!.toLowerCase().startsWith(SWAP_LORA));
      if (lora) s.loras = [{ ...s.loras[0], name: lora }];
    }
    return onThisPod("video", s, lists);
  });
  const result = await submitVideoJob(settings);
  return { result, reel: await patchReel(id, (r) => ({ videoJobs: [...r.videoJobs, result.promptId].slice(-40) })) };
}

// --- Bewertung, Löschen, Einstellungen -------------------------------------------------------

export const getVerdicts = () => read("verdicts", {});

/** Nur vorhandene Dateien des eigenen Ausgabeordners */
export const studioFile = (f: Partial<StudioFile> | undefined): StudioFile => {
  const promptId = cleanPromptId(f?.promptId);
  const out: StudioFile = { filename: String(f?.filename ?? ""), subfolder: String(f?.subfolder ?? ""), ...(promptId ? { promptId } : {}) };
  if (!isStudioFolder(out.subfolder) || !resolveOutputFile(out.subfolder, out.filename)) throw new StudioError("Datei gehört nicht zum Bereich „KI Influencer“");
  return out;
};

export function setVerdict(f: Partial<StudioFile>, verdict: unknown): Promise<Record<string, Verdict>> {
  const key = clipKey(studioFile(f));
  if (verdict !== null && !VERDICTS.includes(verdict as Verdict)) throw new StudioError("Unbekannte Bewertung");
  return locked(async () => {
    const all = { ...(await read("verdicts", {})) };
    if (verdict === null) delete all[key];
    else all[key] = verdict as Verdict;
    await write("verdicts", all);
    return all;
  });
}

export async function removeStudioFiles(list: Partial<StudioFile>[]) {
  const all = (Array.isArray(list) ? list : []).map(studioFile);
  if (!all.length) throw new StudioError("Keine Dateien gewählt");
  // Gehört der Name hier einem anderen Job, ist die gewählte Datei noch nicht kopiert → stehen lassen
  const waiting: string[] = [];
  const files: StudioFile[] = [];
  for (const f of all) {
    const abs = await locateOutput(f);
    const owner = abs || !f.promptId ? null : await mirroredOwner(f);
    if (owner && owner !== f.promptId) waiting.push(`${f.filename}: noch nicht vom Pod kopiert`);
    else files.push(abs ? { ...f, filename: path.basename(abs) } : f);
  }
  const planned = (await read("posts", [])).filter((p) => !p.done && files.some((f) => clipKey(f) === clipKey(p.file)));
  if (planned.length) throw new StudioError(`Dazu gibt es noch einen offenen Post: ${planned.map((p) => p.file.filename).join(", ")}`);
  const result = await deleteFiles(files);
  await locked(async () => {
    const clips = new Set(files.map(clipKey));
    const gone = new Set(files.map(fileKey));
    await write("verdicts", Object.fromEntries(Object.entries(await read("verdicts", {})).filter(([k]) => !clips.has(k))));
    const reels = await read("reels", []);
    if (reels.some((r) => r.start && gone.has(fileKey(r.start)))) await write("reels", reels.map((r) => (r.start && gone.has(fileKey(r.start)) ? { ...r, start: null } : r)));
  });
  return { ...result, failed: [...result.failed, ...waiting] };
}

export const getStudioSettings = (): Promise<StudioSettings> => read("settings", { cameraVideo: "" });

export function saveStudioSettings(input: Partial<StudioSettings>): Promise<StudioSettings> {
  return locked(async () => {
    const next = { cameraVideo: String(input.cameraVideo ?? "").trim().slice(0, 300) };
    if (next.cameraVideo && !/\.(mp4|mov|webm|mkv)$/i.test(next.cameraVideo)) throw new StudioError("Kamera-Referenz muss ein Video sein");
    await write("settings", next);
    return next;
  });
}
