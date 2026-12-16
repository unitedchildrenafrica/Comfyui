import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import {
  CUT_FOLDER,
  CUT_HD_FOLDER,
  CUT_MAX_EXPORTS,
  type Cut,
  type CutClip,
  type CutExport,
  type CutPart,
  type HdFile,
  type HdState,
  type MediaInfo,
  type Segment,
  type Target,
  canCopy,
  cleanClips,
  cleanCutName,
  concatArgs,
  concatLine,
  cutFileBase,
  hdStates,
  insertClips,
  parseProbe,
  partFileName,
  progressSeconds,
  segmentArgs,
  segmentCacheKey,
  targetOf,
  toSegment,
} from "../cut";
import { HD_SHORT_DEFAULT, hdPlan, isHdFolder } from "../hd";
import { config } from "./config";
import { getHistory, getQueue } from "./history";
import { addLocalFile, deletedMap, isDeleted, listMirrored } from "./mirror";
import { serverMode } from "./podLink";
import { getJobs } from "./store";
import { resolveOutputFile, resolveOutputFolder } from "./zip";

// „Schnitt“ (lib/cut.ts): gespeicherte Schnitte, das Zusammensetzen mit ffmpeg und das Warten auf
// HD-Fassungen. Gerechnet wird dort, wo die App läuft – im Server-Modus also auf dem Server, mit den
// gespiegelten Dateien; ein Pod muss dafür nicht laufen.

export interface CutTask {
  cutId: string;
  hd: boolean;
  /** Export als einzelne Clips statt als ein Video */
  parts?: boolean;
  /** waiting = wartet auf HD-Fassungen vom Pod */
  phase: "queued" | "waiting" | "preparing" | "encoding" | "joining" | "done" | "error" | "cancelled";
  /** 0–1 */
  progress: number;
  message: string;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  export?: CutExport;
}

interface Running {
  task: CutTask;
  abort: AbortController;
}

interface State {
  tasks: Map<string, Running>;
  /** es rechnet immer nur ein Schnitt (ffmpeg nimmt schon alle Kerne) */
  renderChain: Promise<unknown>;
  writeChain: Promise<unknown>;
  probes: Map<string, MediaInfo | null>;
  hdOf: Map<string, string | null>;
  ffmpeg: { ok: boolean; at: number } | null;
  resumed: boolean;
}

const g = globalThis as unknown as { __cuts?: State };
const st = (g.__cuts ??= { tasks: new Map(), renderChain: Promise.resolve(), writeChain: Promise.resolve(), probes: new Map(), hdOf: new Map(), ffmpeg: null, resumed: false });

const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = () => process.env.FFPROBE_PATH || "ffprobe";
const cutsFile = () => config.dataPath("cuts.json");
const cacheDir = () => config.dataPath("cut-cache");
/** Einzeln exportierte Clips: ein Ordner je Export (nicht im Ausgabeordner – sie sollen nicht in die Galerie) */
const PARTS_NAME = /^[A-Za-z0-9_-]{1,120}$/;
const partsDir = (folder: string) => (PARTS_NAME.test(folder) ? config.dataPath("cut-exports", folder) : null);
const removeParts = async (e: CutExport) => {
  const dir = e.parts ? partsDir(e.filename) : null;
  if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
};
/** Zwischenspeicher der kodierten Abschnitte: unbenutzt nach 3 Tagen weg */
const CACHE_MS = 3 * 24 * 3600_000;
/** HD-Job weder in der Warteschlange noch als Datei da → nach dieser Zeit gilt er als verloren */
const LOST_MS = Number(process.env.CUT_HD_LOST_MS) || 4 * 60_000;
const WAIT_MAX_MS = 48 * 3600_000;
const WAIT_POLL_MS = 8000;

export class CutError extends Error {}
class Cancelled extends Error {}

// --- Speicher -------------------------------------------------------------------------

async function readCuts(): Promise<Cut[]> {
  try {
    const j = JSON.parse(await fs.readFile(cutsFile(), "utf8")) as { cuts?: Cut[] };
    return Array.isArray(j.cuts) ? j.cuts : [];
  } catch {
    return [];
  }
}

/** Lesen–ändern–schreiben, nacheinander (Export-Ende und Speichern aus dem Browser kommen sich sonst in die Quere) */
function mutate<T>(fn: (cuts: Cut[]) => T | Promise<T>): Promise<T> {
  const job = st.writeChain.then(async () => {
    const cuts = await readCuts();
    const result = await fn(cuts);
    await fs.mkdir(path.dirname(cutsFile()), { recursive: true });
    const tmp = `${cutsFile()}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ cuts }, null, 1));
    await fs.rename(tmp, cutsFile());
    return result;
  });
  st.writeChain = job.catch(() => {});
  return job;
}

const exists = (abs: string | null) => (abs ? fs.stat(abs).then((s) => s.isFile() && s.size > 0, () => false) : Promise.resolve(false));

/** Exporte, deren Datei es noch gibt (in der Galerie gelöschte fallen heraus) */
async function liveExports(cut: Cut): Promise<CutExport[]> {
  const out = await Promise.all(
    (cut.exports ?? []).map(async (e): Promise<CutExport | null> => {
      if (!e.parts) return (await exists(resolveOutputFile(e.subfolder, e.filename))) ? e : null;
      // Einzelne Clips: nur die, die es noch gibt
      const dir = partsDir(e.filename);
      const keep = await Promise.all(e.parts.map((p) => exists(dir && path.join(dir, p.filename))));
      const parts = e.parts.filter((_, i) => keep[i]);
      return parts.length ? { ...e, parts } : null;
    }),
  );
  return out.filter((e): e is CutExport => !!e);
}

export async function listCuts(): Promise<Cut[]> {
  const cuts = await readCuts();
  const out = await Promise.all(cuts.map(async (c) => ({ ...c, exports: await liveExports(c) })));
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getCut(id: string): Promise<Cut | null> {
  const cut = (await readCuts()).find((c) => c.id === id);
  return cut ? { ...cut, exports: await liveExports(cut) } : null;
}

/** Länge der Clips nachtragen, die noch keine haben (für die Gesamtlänge und das Kürzen) */
async function fillDurations(clips: CutClip[]) {
  if (!(await ffmpegAvailable())) return;
  const todo = clips.filter((c) => !c.duration);
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (c) => {
        const abs = resolveOutputFile(c.subfolder, c.filename);
        const info = abs ? await probe(abs).catch(() => null) : null;
        if (info?.duration) c.duration = Math.round(info.duration * 1000) / 1000;
      }),
    );
  }
}

/** Schnitt anlegen (ohne id) oder Name/Clips ersetzen. */
export async function saveCut(input: { id?: unknown; name?: unknown; clips?: unknown }): Promise<Cut> {
  const clips = input.clips === undefined ? null : cleanClips(input.clips);
  if (clips) await fillDurations(clips);
  return mutate((cuts) => {
    const now = Date.now();
    let cut = typeof input.id === "string" ? cuts.find((c) => c.id === input.id) : undefined;
    if (typeof input.id === "string" && !cut) throw new CutError("Diesen Schnitt gibt es nicht mehr");
    if (!cut) {
      cut = { id: randomUUID().replace(/-/g, "").slice(0, 12), name: cleanCutName(input.name), clips: [], createdAt: now, updatedAt: now, exports: [] };
      cuts.push(cut);
    } else if (input.name !== undefined) cut.name = cleanCutName(input.name);
    if (clips) cut.clips = clips;
    cut.updatedAt = now;
    return cut;
  });
}

/** Clips hinten anhängen (Galerie → „Zum Schnitt“). Ohne id entsteht ein neuer Schnitt. */
export async function appendClips(input: { id?: unknown; name?: unknown; clips?: unknown }): Promise<{ cut: Cut; added: number }> {
  const add = cleanClips(input.clips);
  if (!add.length) throw new CutError("Keine Videos gewählt");
  await fillDurations(add);
  return mutate((cuts) => {
    const now = Date.now();
    let cut = typeof input.id === "string" && input.id ? cuts.find((c) => c.id === input.id) : undefined;
    if (typeof input.id === "string" && input.id && !cut) throw new CutError("Diesen Schnitt gibt es nicht mehr");
    if (!cut) {
      cut = { id: randomUUID().replace(/-/g, "").slice(0, 12), name: cleanCutName(input.name), clips: [], createdAt: now, updatedAt: now, exports: [] };
      cuts.push(cut);
    }
    // Schlüssel neu vergeben, damit sie im Schnitt eindeutig bleiben
    // … und an ihre Stelle einsortiert (alle Clip 1, dann alle Clip 2 …), nicht hinten angehängt
    cut.clips = cleanClips(insertClips(cut.clips, add.map((c) => ({ ...c, key: "" }))));
    cut.updatedAt = now;
    return { cut, added: add.length };
  });
}

/** Schnitt löschen – fertige Videos bleiben in der Galerie, einzeln exportierte Clips gehen mit. */
export async function deleteCut(id: string) {
  cancelExport(id);
  const gone = await mutate((cuts) => {
    const i = cuts.findIndex((c) => c.id === id);
    return i >= 0 ? cuts.splice(i, 1)[0] : null;
  });
  for (const e of gone?.exports ?? []) await removeParts(e);
}

/** Fertige Schnitte als Galerie-Einträge (Pod-Modus: sie stehen nicht im ComfyUI-Verlauf) */
export async function cutExportFiles(): Promise<{ filename: string; subfolder: string; promptId: string; timestamp: number }[]> {
  const cuts = await listCuts();
  // einzeln exportierte Clips gehören nicht dazu (liegen außerhalb des Ausgabeordners)
  return cuts.flatMap((c) => c.exports.filter((e) => !e.parts).map((e) => ({ filename: e.filename, subfolder: e.subfolder, promptId: e.promptId, timestamp: e.createdAt })));
}

/** Dateien eines Exports aus einzelnen Clips (für Download, ZIP und Ansehen) */
export async function exportParts(cutId: string, exportId: string): Promise<{ name: string; files: { abs: string; filename: string; size: number }[] } | null> {
  const exp = (await getCut(cutId))?.exports.find((e) => e.promptId === exportId && e.parts);
  const dir = exp ? partsDir(exp.filename) : null;
  if (!exp || !dir) return null;
  return { name: exp.filename, files: exp.parts!.map((p) => ({ abs: path.join(dir, p.filename), filename: p.filename, size: p.bytes })) };
}

/** Export aus einzelnen Clips samt Dateien löschen (ganze Videos löscht man in der Galerie) */
export async function deleteExport(cutId: string, exportId: string): Promise<boolean> {
  const gone = await mutate((cuts) => {
    const c = cuts.find((x) => x.id === cutId);
    const i = c?.exports?.findIndex((e) => e.promptId === exportId && e.parts) ?? -1;
    return c && i >= 0 ? c.exports.splice(i, 1)[0] : null;
  });
  if (gone) await removeParts(gone);
  return !!gone;
}

// --- ffmpeg ---------------------------------------------------------------------------

function run(bin: string, args: string[], opts: { onLine?: (line: string) => void; signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (!opts.onLine) {
        out += d;
        return;
      }
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) opts.onLine(l.trim());
    });
    child.stderr.on("data", (d: string) => (err = (err + d).slice(-3000)));
    const kill = () => child.kill("SIGKILL");
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.on("error", (e: NodeJS.ErrnoException) => {
      opts.signal?.removeEventListener("abort", kill);
      reject(e.code === "ENOENT" ? new CutError(NO_FFMPEG) : e);
    });
    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", kill);
      if (opts.signal?.aborted) reject(new Cancelled());
      else if (code === 0) resolve(out);
      else reject(new CutError(`ffmpeg-Fehler (${code}): ${err.trim().split("\n").slice(-3).join(" · ") || "unbekannt"}`));
    });
  });
}

export const NO_FFMPEG = "ffmpeg ist auf diesem Rechner nicht installiert – auf dem Server einmal „bash /root/setup-server.sh“ ausführen (installiert es mit)";

export async function ffmpegAvailable(): Promise<boolean> {
  const hit = st.ffmpeg;
  if (hit && (hit.ok || Date.now() - hit.at < 30_000)) return hit.ok;
  const ok = await Promise.all([run(FFMPEG(), ["-version"]), run(FFPROBE(), ["-version"])]).then(() => true, () => false);
  st.ffmpeg = { ok, at: Date.now() };
  return ok;
}

async function probe(abs: string): Promise<MediaInfo | null> {
  const s = await fs.stat(abs);
  const k = `${abs}|${s.mtimeMs}|${s.size}`;
  if (st.probes.has(k)) return st.probes.get(k)!;
  const out = await run(FFPROBE(), ["-v", "error", "-of", "json", "-show_streams", "-show_format", abs]);
  const info = parseProbe(JSON.parse(out));
  if (st.probes.size > 5000) st.probes.clear();
  st.probes.set(k, info);
  return info;
}

// --- Vorschaubilder für die Timeline ---------------------------------------------------

let thumbsRunning = 0;
const thumbQueue: (() => void)[] = [];
const thumbJobs = new Map<string, Promise<string | null>>();

/** höchstens drei ffmpeg gleichzeitig – eine Timeline fragt schnell hundert Bilder an */
async function thumbSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (thumbsRunning >= 3) await new Promise<void>((resolve) => thumbQueue.push(resolve));
  thumbsRunning++;
  try {
    return await fn();
  } finally {
    thumbsRunning--;
    thumbQueue.shift()?.();
  }
}

/**
 * Kleines JPEG eines Videos an der Stelle t (Sekunden), zwischengespeichert. null = geht hier nicht
 * (Datei liegt nicht auf diesem Rechner oder ffmpeg fehlt) – die Seite zeigt dann das Video selbst.
 */
export async function clipThumb(subfolder: string, filename: string, t: number): Promise<string | null> {
  const abs = resolveOutputFile(subfolder, filename);
  if (!abs || !/\.(mp4|webm|mov|mkv)$/i.test(abs)) return null;
  const s = await fs.stat(abs).catch(() => null);
  if (!s?.isFile() || !(await ffmpegAvailable())) return null;
  const at = Math.max(0, Math.round((Number.isFinite(t) ? t : 0) * 10) / 10);
  const key = createHash("sha1").update(`${abs}|${s.mtimeMs}|${s.size}|${at}|v1`).digest("hex");
  const out = path.join(cacheDir(), `th_${key}.jpg`);
  if (await exists(out)) return out;
  const running = thumbJobs.get(out);
  if (running) return running;
  const job = thumbSlot(async () => {
    await fs.mkdir(cacheDir(), { recursive: true });
    const part = `${out}.${process.pid}.part`;
    const shot = (pos: number) => run(FFMPEG(), ["-hide_banner", "-loglevel", "error", "-y", "-ss", pos.toFixed(2), "-i", abs, "-frames:v", "1", "-vf", "scale=-2:120", "-q:v", "6", "-f", "mjpeg", part]);
    try {
      await shot(at);
      // hinter dem letzten Bild kommt nichts heraus → den Anfang nehmen
      if (!(await exists(part)) && at > 0) await shot(0);
      if (!(await exists(part))) return null;
      await fs.rename(part, out);
      return out;
    } catch {
      await fs.rm(part, { force: true }).catch(() => {});
      return null;
    }
  }).finally(() => thumbJobs.delete(out));
  thumbJobs.set(out, job);
  return job;
}

async function cleanCache() {
  const dir = cacheDir();
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const now = Date.now();
  await Promise.all(
    names.map(async (n) => {
      const abs = path.join(dir, n);
      const s = await fs.stat(abs).catch(() => null);
      if (s && now - s.mtimeMs > CACHE_MS) await fs.rm(abs, { force: true }).catch(() => {});
    }),
  );
}

const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/**
 * Einen Abschnitt ins Zielformat kodieren – mit Zwischenspeicher: schon einmal gerechnete Abschnitte
 * (z. B. nur die Reihenfolge geändert) werden wiederverwendet. Gibt die fertige Datei zurück.
 */
async function encodeSegment(seg: Segment, target: Target, signal: AbortSignal, onSeconds: (sec: number) => void): Promise<string> {
  const fileStat = await fs.stat(seg.src);
  const key = createHash("sha1").update(segmentCacheKey(seg, target, `${fileStat.mtimeMs}|${fileStat.size}`)).digest("hex");
  const out = path.join(cacheDir(), `seg_${key}.mp4`);
  if (await exists(out)) {
    const now = new Date();
    await fs.utimes(out, now, now).catch(() => {});
    return out;
  }
  const part = `${out}.${process.pid}.part.mp4`;
  try {
    await run(FFMPEG(), segmentArgs(seg, target, part), {
      signal,
      onLine: (line) => {
        const sec = progressSeconds(line);
        if (sec !== null) onSeconds(Math.min(sec, seg.seconds));
      },
    });
    await fs.rename(part, out);
  } catch (err) {
    await fs.rm(part, { force: true }).catch(() => {});
    throw err;
  }
  return out;
}

/** Schnitt im Verzeichnis der Schnitte festhalten (neueste zuerst) */
async function recordExport(cutId: string, exp: CutExport) {
  const dropped = await mutate((cuts) => {
    const c = cuts.find((x) => x.id === cutId);
    if (!c) return [exp];
    const all = [exp, ...(c.exports ?? [])];
    c.exports = all.slice(0, CUT_MAX_EXPORTS);
    if (exp.hd) c.hdWanted = null;
    return all.slice(CUT_MAX_EXPORTS);
  });
  // was aus der Liste fällt (oder ein inzwischen gelöschter Schnitt): einzelne Clips wären sonst unerreichbar
  for (const e of dropped) await removeParts(e);
}

/**
 * Export als einzelne Clips (zum Weiterschneiden in CapCut o. Ä.): je Clip eine Datei in einem eigenen
 * Ordner, durchnummeriert in der Reihenfolge des Schnitts. Ungekürzte Clips werden unverändert kopiert,
 * gekürzte bildgenau neu kodiert – in ihrer eigenen Größe und Bildrate, nichts wird angeglichen.
 */
async function renderParts(cut: Cut, hd: boolean, segs: Segment[], sources: string[], total: number, task: CutTask, signal: AbortSignal): Promise<CutExport> {
  const parent = config.dataPath("cut-exports");
  await fs.mkdir(parent, { recursive: true });
  const base = `${cutFileBase(cut.name)}${hd ? "_HD" : ""}_Clips_${stamp()}`;
  let folder = base;
  for (let n = 2; await fs.stat(path.join(parent, folder)).then(() => true, () => false); n++) folder = `${base}_${n}`;
  const dir = partsDir(folder);
  if (!dir) throw new CutError("Ordnername ungültig");
  const tmp = path.join(parent, `.${folder}.part`);
  const createdAt = Date.now();
  const parts: CutPart[] = [];
  let encoded = 0;
  try {
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.mkdir(tmp, { recursive: true });
    task.phase = "encoding";
    let done = 0;
    for (let i = 0; i < segs.length; i++) {
      if (signal.aborted) throw new Cancelled();
      const seg = segs[i];
      task.message = `Clip ${i + 1} von ${segs.length} …`;
      let src = seg.src;
      let filename = partFileName(i, segs.length, sources[i]);
      if (seg.trimmed) {
        src = await encodeSegment(seg, targetOf([seg]), signal, (sec) => (task.progress = Math.min(0.97, (done + sec) / total)));
        filename = partFileName(i, segs.length, sources[i], ".mp4");
        encoded++;
      }
      // FICLONE: wo das Dateisystem es kann, belegt die Kopie keinen zusätzlichen Platz
      await fs.copyFile(src, path.join(tmp, filename), fsConstants.COPYFILE_FICLONE);
      const size = (await fs.stat(path.join(tmp, filename))).size;
      parts.push({ filename, seconds: Math.round(seg.seconds * 100) / 100, bytes: size });
      done += seg.seconds;
      task.progress = Math.min(0.97, done / total);
    }
    task.phase = "joining";
    task.message = "Lege die Clips ab …";
    await fs.rename(tmp, dir);
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  const first = segs[0].info;
  const exp: CutExport = {
    filename: folder,
    subfolder: "",
    promptId: `cut-${cut.id}-${createdAt.toString(36)}`,
    hd,
    createdAt,
    seconds: Math.round(total * 100) / 100,
    bytes: parts.reduce((sum, p) => sum + p.bytes, 0),
    clips: parts.length,
    width: first.width,
    height: first.height,
    mode: encoded ? "encode" : "copy",
    parts,
  };
  await recordExport(cut.id, exp);
  return exp;
}

async function render(cut: Cut, hd: boolean, task: CutTask, signal: AbortSignal, asParts = false): Promise<CutExport> {
  if (!cut.clips.length) throw new CutError("Der Schnitt ist leer");
  if (!(await ffmpegAvailable())) throw new CutError(NO_FFMPEG);
  task.phase = "preparing";
  task.message = "Prüfe die Clips …";
  task.progress = 0;

  // Welche Datei je Clip? HD-Schnitt: die HD-Fassung, wo es eine gibt
  const states = hd ? (await cutHdStates(cut, false)).states : null;
  const open = states?.filter((s) => s.state === "missing" || s.state === "pending").length ?? 0;
  if (open) throw new CutError(`${open} ${open === 1 ? "Clip hat" : "Clips haben"} noch keine HD-Fassung`);
  const segs: Segment[] = [];
  /** Dateiname der Quelle je Clip (HD-Schnitt: der der HD-Fassung) */
  const sources: string[] = [];
  let firstHd = -1;
  for (let i = 0; i < cut.clips.length; i++) {
    const clip = cut.clips[i];
    const s = states?.[i];
    const file = s?.state === "ready" ? s : clip;
    if (s?.state === "ready" && firstHd < 0) firstHd = i;
    const abs = resolveOutputFile(file.subfolder, file.filename);
    if (!abs || !(await exists(abs))) {
      throw new CutError(`Clip ${i + 1} („${clip.label}“) liegt nicht ${serverMode() ? "auf dem Server (gelöscht oder noch nicht vom Pod kopiert)" : "mehr im Ausgabeordner"}`);
    }
    const info = await probe(abs);
    if (!info || !info.width || !info.height) throw new CutError(`Clip ${i + 1} („${clip.label}“) ist kein lesbares Video`);
    segs.push(toSegment(clip, abs, info));
    sources.push(file.filename);
  }
  if (signal.aborted) throw new Cancelled();

  const total = segs.reduce((sum, s) => sum + s.seconds, 0);
  await fs.mkdir(cacheDir(), { recursive: true });
  await cleanCache();
  if (asParts) return renderParts(cut, hd, segs, sources, total, task, signal);
  const copy = canCopy(segs);
  const target = targetOf(segs, Math.max(0, firstHd));
  let parts: string[];
  if (copy) parts = segs.map((s) => s.src);
  else {
    task.phase = "encoding";
    parts = [];
    let done = 0;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      task.message = `Clip ${i + 1} von ${segs.length} wird angepasst …`;
      const out = await encodeSegment(seg, target, signal, (sec) => (task.progress = Math.min(0.97, (done + sec) / total)));
      done += seg.seconds;
      task.progress = Math.min(0.97, done / total);
      parts.push(out);
    }
  }

  task.phase = "joining";
  task.message = "Setze zusammen …";
  const subfolder = hd ? CUT_HD_FOLDER : CUT_FOLDER;
  const dir = resolveOutputFolder(subfolder);
  if (!dir) throw new CutError("Ausgabeordner ungültig");
  await fs.mkdir(dir, { recursive: true });
  const base = `${cutFileBase(cut.name)}${hd ? "_HD" : ""}_${stamp()}`;
  let filename = `${base}.mp4`;
  for (let n = 2; await exists(path.join(dir, filename)); n++) filename = `${base}_${n}.mp4`;
  const list = path.join(cacheDir(), `list_${cut.id}_${Date.now().toString(36)}.txt`);
  // „.…“-Name: halbfertige Datei taucht in Galerie und ZIP nicht auf
  const tmp = path.join(dir, `.${filename}.part`);
  try {
    await fs.writeFile(list, parts.map(concatLine).join("\n") + "\n");
    const args = concatArgs(list, tmp);
    args.splice(args.length - 1, 0, "-f", "mp4");
    await run(FFMPEG(), args, { signal });
    await fs.rename(tmp, path.join(dir, filename));
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  } finally {
    await fs.rm(list, { force: true }).catch(() => {});
  }

  const abs = path.join(dir, filename);
  const info = await probe(abs).catch(() => null);
  const size = (await fs.stat(abs)).size;
  const exp: CutExport = {
    filename,
    subfolder,
    promptId: `cut-${cut.id}-${Date.now().toString(36)}`,
    hd,
    createdAt: Date.now(),
    seconds: Math.round((info?.duration || total) * 100) / 100,
    bytes: size,
    clips: segs.length,
    width: info?.width ?? target.width,
    height: info?.height ?? target.height,
    mode: copy ? "copy" : "encode",
  };
  // Server-Modus: in den Index der Galerie eintragen (wie ein gespiegeltes Video)
  if (serverMode()) await addLocalFile({ filename, subfolder, kind: "video", promptId: exp.promptId, timestamp: exp.createdAt, durationMs: null });
  await recordExport(cut.id, exp);
  return exp;
}

// --- HD -------------------------------------------------------------------------------

/** Zu welchem Original-Job gehört ein HD-Job? (steht im gespeicherten Job; ändert sich nie → merken) */
async function resolveHdOf(ids: string[]) {
  const unknown = [...new Set(ids.filter((id) => !st.hdOf.has(id)))];
  if (!unknown.length) return;
  const jobs = await getJobs(unknown);
  if (st.hdOf.size > 20_000) st.hdOf.clear();
  // Jobs ohne gespeicherte Einstellungen nicht merken – die Datei kann gleich noch kommen
  for (const id of unknown) if (jobs[id]) st.hdOf.set(id, jobs[id].hd?.of ?? null);
}

/** HD-Fassungen, die als Datei hier liegen – mit dem Original-Job, zu dem sie gehören */
async function listHdFiles(): Promise<HdFile[]> {
  let files: { filename: string; subfolder: string; promptId: string; timestamp: number }[];
  if (serverMode()) files = await listMirrored((f) => f.kind === "video" && isHdFolder(f.subfolder));
  else {
    const entries = await getHistory(5000).catch(() => []);
    files = entries.filter((e) => e.status === "success").flatMap((e) => e.files.filter((f) => f.kind === "video" && f.type === "output").map((f) => ({ filename: f.filename, subfolder: f.subfolder, promptId: e.promptId, timestamp: e.timestamp })));
  }
  files = files.filter((f) => isHdFolder(f.subfolder) && f.subfolder !== CUT_HD_FOLDER && !f.subfolder.startsWith(CUT_HD_FOLDER + "/"));
  await resolveHdOf(files.map((f) => f.promptId));
  const out: HdFile[] = [];
  for (const f of files) {
    const of = st.hdOf.get(f.promptId);
    if (of && (serverMode() || (await exists(resolveOutputFile(f.subfolder, f.filename))))) out.push({ ...f, of });
  }
  return out;
}

/**
 * Je Clip der Stand der HD-Fassung. withQueue: auch nachsehen, welche gerade eingereiht sind
 * (queueOk = false: kein Pod hat geantwortet, „eingereiht“ ist dann unbekannt).
 */
export async function cutHdStates(cut: Cut, withQueue = true): Promise<{ states: HdState[]; queueOk: boolean }> {
  const ids = [...new Set(cut.clips.filter((c) => !isHdFolder(c.subfolder)).map((c) => c.promptId))];
  const jobs = await getJobs(ids);
  const skip: Record<string, string | undefined> = {};
  for (const c of hdPlan(ids, jobs, HD_SHORT_DEFAULT)) if (c.skip) skip[c.promptId] = c.skip;
  const files = await listHdFiles();
  let states = hdStates(cut.clips, files, skip);
  let queueOk = true;
  if (withQueue && states.some((s) => s.state === "missing")) {
    const pending = new Set<string>();
    const note = async (promptIds: string[]) => {
      await resolveHdOf(promptIds);
      for (const id of promptIds) {
        const of = st.hdOf.get(id);
        if (of) pending.add(of);
      }
    };
    try {
      const q = await getQueue();
      await note([...q.running, ...q.pending].map((e) => e.promptId));
    } catch {
      queueOk = false;
    }
    states = hdStates(cut.clips, files, skip, pending);
    // Server-Modus: auf dem Pod schon fertig, aber noch nicht hierher kopiert (große Dateien, oder der
    // Server war kurz aus) – das zählt als „in Arbeit“, nicht als verloren. Hier gelöschte zählen nicht.
    if (queueOk && serverMode() && states.some((s) => s.state === "missing")) {
      try {
        const deletedAt = await deletedMap();
        const done = (await getHistory(300)).filter((e) => e.status === "success" && e.files.some((f) => f.kind === "video" && isHdFolder(f.subfolder) && !isDeleted(deletedAt, f, e.timestamp)));
        await note(done.map((e) => e.promptId));
        states = hdStates(cut.clips, files, skip, pending);
      } catch {}
    }
  }
  return { states, queueOk };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(t);
      reject(new Cancelled());
    };
    signal.addEventListener("abort", stop, { once: true });
  });

/** Wartet, bis alle HD-Fassungen als Datei da sind. Bricht ab, wenn ein HD-Job verloren ging. */
async function waitForHd(cutId: string, task: CutTask, signal: AbortSignal) {
  const started = Date.now();
  const lastPending = new Map<string, number>();
  for (;;) {
    if (signal.aborted) throw new Cancelled();
    const cut = await getCut(cutId);
    if (!cut) throw new CutError("Der Schnitt wurde gelöscht");
    const { states, queueOk } = await cutHdStates(cut);
    const open = new Map<string, { label: string; pending: boolean }>();
    states.forEach((s, i) => {
      if (s.state === "missing" || s.state === "pending") open.set(cut.clips[i].promptId, { label: cut.clips[i].label, pending: s.state === "pending" });
    });
    if (!open.size) return;
    const need = new Set(cut.clips.filter((_, i) => states[i].state !== "original").map((c) => c.promptId)).size;
    task.phase = "waiting";
    task.progress = need ? (need - open.size) / need : 0;
    task.message = `Warte auf ${open.size} HD-${open.size === 1 ? "Fassung" : "Fassungen"} (${need - open.size} von ${need} fertig)${queueOk ? "" : " – Pod antwortet gerade nicht"}`;
    const now = Date.now();
    if (queueOk) {
      const lost: string[] = [];
      for (const [id, o] of open) {
        if (o.pending) lastPending.set(id, now);
        else if (now - (lastPending.get(id) ?? started) > LOST_MS) lost.push(o.label);
      }
      if (lost.length) {
        throw new CutError(
          `Die HD-Fassung von „${lost[0]}“${lost.length > 1 ? ` und ${lost.length - 1} weiteren` : ""} ist nicht entstanden (Job fehlgeschlagen, abgebrochen oder Pod gestoppt). „In HD“ noch einmal drücken – es werden nur die fehlenden neu eingereiht.`,
        );
      }
    }
    if (now - started > WAIT_MAX_MS) throw new CutError("Nach 48 Stunden fehlen noch HD-Fassungen – abgebrochen");
    await sleep(WAIT_POLL_MS, signal);
  }
}

// --- Aufgaben -------------------------------------------------------------------------

export function taskOf(cutId: string): CutTask | null {
  return st.tasks.get(cutId)?.task ?? null;
}

export function allTasks(): Record<string, CutTask> {
  return Object.fromEntries([...st.tasks].map(([id, r]) => [id, r.task]));
}

const active = (t: CutTask | null | undefined) => !!t && !["done", "error", "cancelled"].includes(t.phase);

/**
 * Schnitt zusammensetzen. hd: aus den HD-Fassungen; wait: vorher warten, bis alle da sind
 * (die HD-Jobs laufen auf dem Pod). Läuft im Hintergrund weiter, auch wenn der Browser zu ist.
 */
export async function startExport(cutId: string, opts: { hd?: boolean; wait?: boolean; parts?: boolean } = {}): Promise<CutTask> {
  const cut = await getCut(cutId);
  if (!cut) throw new CutError("Diesen Schnitt gibt es nicht mehr");
  if (!cut.clips.length) throw new CutError("Der Schnitt ist leer");
  if (active(taskOf(cutId))) throw new CutError("Dieser Schnitt wird gerade schon erstellt");
  if (!(await ffmpegAvailable())) throw new CutError(NO_FFMPEG);
  const hd = !!opts.hd;
  const parts = !!opts.parts;
  const task: CutTask = { cutId, hd, parts, phase: "queued", progress: 0, message: "Wartet …", startedAt: Date.now() };
  const abort = new AbortController();
  st.tasks.set(cutId, { task, abort });
  if (hd && opts.wait) {
    await mutate((cuts) => {
      const c = cuts.find((x) => x.id === cutId);
      if (c) c.hdWanted = { at: Date.now(), ...(parts ? { parts: true } : {}) };
    });
  }
  const clearWanted = () =>
    mutate((cuts) => {
      const c = cuts.find((x) => x.id === cutId);
      if (c?.hdWanted) c.hdWanted = null;
    }).catch(() => {});

  void (async () => {
    try {
      if (hd && opts.wait) await waitForHd(cutId, task, abort.signal);
      task.phase = "queued";
      task.message = "Wartet, bis ein anderer Schnitt fertig ist …";
      const job = st.renderChain.then(async () => {
        if (abort.signal.aborted) throw new Cancelled();
        const fresh = await getCut(cutId);
        if (!fresh) throw new CutError("Der Schnitt wurde gelöscht");
        return render(fresh, hd, task, abort.signal, parts);
      });
      st.renderChain = job.catch(() => {});
      task.export = await job;
      task.phase = "done";
      task.progress = 1;
      task.message = "Fertig";
    } catch (err) {
      if (err instanceof Cancelled) {
        task.phase = "cancelled";
        task.message = "Abgebrochen";
      } else {
        task.phase = "error";
        task.error = err instanceof Error ? err.message : String(err);
        task.message = task.error;
        if (!(err instanceof CutError)) console.error("[schnitt]", err);
      }
      if (hd) await clearWanted();
    } finally {
      task.finishedAt = Date.now();
    }
  })();
  return task;
}

export function cancelExport(cutId: string): boolean {
  const r = st.tasks.get(cutId);
  if (!r || !active(r.task)) return false;
  r.abort.abort();
  return true;
}

/** Nach einem Neustart der App: „In HD“-Aufträge, die noch auf den Pod warteten, wieder aufnehmen. */
export async function resumeCutWaits() {
  if (st.resumed) return;
  st.resumed = true;
  try {
    for (const cut of await readCuts()) {
      if (cut.hdWanted && !active(taskOf(cut.id))) await startExport(cut.id, { hd: true, wait: true, parts: !!cut.hdWanted.parts }).catch(() => {});
    }
  } catch {}
}
