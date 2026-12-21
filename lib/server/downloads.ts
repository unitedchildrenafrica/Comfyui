import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  MODEL_TYPES,
  type ModelType,
  civitaiType,
  guessTypeFromPath,
  parseModelLink,
  sanitizeModelFilename,
} from "../modelLinks";
import { clearNodeInfoCache } from "./comfy";
import { config } from "./config";

// --- Link auflösen -------------------------------------------------------------------

export interface ResolvedFile {
  url: string;
  filename: string;
  sizeBytes: number | null;
  type: ModelType | null;
  label: string;
  primary: boolean;
}

export interface Resolved {
  source: "civitai" | "huggingface" | "direct";
  title: string;
  baseModel?: string;
  versions?: { id: number; name: string }[];
  versionId?: number;
  files: ResolvedFile[];
  tokenMissing?: boolean;
  /** Hinweis für die UI, z. B. wenn die Civitai-Infos gesperrt waren */
  notice?: string;
}

interface CivitaiVersion {
  id: number;
  modelId: number;
  name: string;
  baseModel: string;
  model?: { name: string; type: string };
  files: { id: number; name: string; type: string; sizeKB: number; primary?: boolean; downloadUrl: string }[];
}

class CivitaiApiError extends Error {
  constructor(public status: number) {
    super(
      status === 451
        ? "Civitai sperrt die Modell-Infos für den Standort des Pods (HTTP 451)."
        : status === 404
          ? "Civitai: Modell/Version nicht gefunden (404)."
          : `Civitai antwortet mit HTTP ${status}.`,
    );
  }
}

/**
 * Ohne Civitai-API (z. B. Region gesperrt, 451): Dateiname und Größe direkt über den
 * Download-Link ermitteln. Civitai leitet auf den Speicher um; der Dateiname steht im
 * Parameter b2ContentDisposition bzw. im Content-Disposition-Header.
 */
export async function probeDownload(rawUrl: string): Promise<{ filename: string | null; sizeBytes: number | null }> {
  const { url, headers } = authedUrl(rawUrl);
  const res = await fetch(url, { headers: { ...headers, range: "bytes=0-0" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
  await res.body?.cancel().catch(() => {});
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? `Download verweigert (HTTP ${res.status}) – CIVITAI_TOKEN fehlt oder Modell braucht Login`
        : `Download-Link antwortet mit HTTP ${res.status}`,
    );
  }
  const fromHeader = (v: string | null) => {
    if (!v) return null;
    const star = v.match(/filename\*=UTF-8''([^;]+)/i);
    if (star) return decodeURIComponent(star[1]);
    return v.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
  };
  let filename = fromHeader(res.headers.get("content-disposition"));
  if (!filename) {
    try {
      filename = fromHeader(new URL(res.url).searchParams.get("b2ContentDisposition"));
    } catch {}
  }
  const total = res.headers.get("content-range")?.match(/\/(\d+)$/)?.[1] ?? res.headers.get("content-length");
  const sizeBytes = total && Number(total) > 1 ? Number(total) : null;
  return { filename, sizeBytes };
}

export async function civitaiApi<T>(host: string, pathName: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (config.civitaiToken) headers.authorization = `Bearer ${config.civitaiToken}`;
  // civitai.red (NSFW) und civitai.com haben dieselbe API – bei Fehler die andere probieren
  const hosts = [host, host === "civitai.com" ? "civitai.red" : "civitai.com"];
  let last: unknown;
  for (const h of hosts) {
    try {
      const res = await fetch(`https://${h}${pathName}`, { headers, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return (await res.json()) as T;
      last = new CivitaiApiError(res.status);
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error("Civitai nicht erreichbar");
}

export async function resolveLink(input: string, versionOverride?: number): Promise<Resolved> {
  const link = parseModelLink(input);
  if (!link) throw new Error("Link nicht erkannt. Erlaubt: Civitai-Modellseite/Download-Link, Hugging Face (resolve/blob) oder direkter Link.");

  if (link.kind === "civitai") {
    let versionId = versionOverride ?? link.versionId;
    let versions: { id: number; name: string }[] | undefined;
    let title = "";
    if (link.modelId) {
      try {
        const model = await civitaiApi<{ name: string; type: string; modelVersions: { id: number; name: string }[] }>(
          link.host,
          `/api/v1/models/${link.modelId}`,
        );
        versions = model.modelVersions.map((v) => ({ id: v.id, name: v.name }));
        versionId ??= versions[0]?.id;
        title = model.name;
      } catch (err) {
        // Mit modelVersionId im Link geht es über den Download-Link weiter
        if (!versionId)
          throw new Error(
            `${err instanceof Error ? err.message : "Civitai-Infos nicht verfügbar."} Nimm stattdessen den Download-Link (auf Civitai beim Download-Knopf „Link kopieren“).`,
          );
      }
    }
    if (!versionId) throw new Error("Keine Version gefunden");
    let v: CivitaiVersion;
    try {
      v = await civitaiApi<CivitaiVersion>(link.host, `/api/v1/model-versions/${versionId}`);
    } catch (err) {
      // Info-Schnittstelle gesperrt/kaputt → direkt über den Download-Link weitermachen
      const dlUrl = `https://${link.host}/api/download/models/${versionId}${link.fileId ? `?fileId=${link.fileId}` : ""}`;
      const probe = await probeDownload(dlUrl);
      const filename = probe.filename ? (sanitizeModelFilename(probe.filename) ?? probe.filename) : `civitai_${versionId}.safetensors`;
      return {
        source: "civitai",
        title: probe.filename ?? `Civitai ${versionId}`,
        versionId,
        tokenMissing: !config.civitaiToken,
        notice: `${err instanceof Error ? err.message : "Civitai-Infos nicht verfügbar."} Dateiname und Größe kommen direkt vom Download – bitte den Ordner selbst wählen.`,
        files: [
          {
            url: dlUrl,
            filename,
            sizeBytes: probe.sizeBytes,
            type: guessTypeFromPath(filename),
            label: "Civitai-Download",
            primary: true,
          },
        ],
      };
    }
    const modelType = v.model?.type ?? "Checkpoint";
    let files = v.files;
    if (link.fileId && !versionOverride) files = files.filter((f) => f.id === link.fileId);
    return {
      source: "civitai",
      title: `${title || v.model?.name || "Civitai"} – ${v.name}`,
      baseModel: v.baseModel,
      versions,
      versionId: v.id,
      tokenMissing: !config.civitaiToken,
      files: files.map((f) => ({
        // Download immer über den Host aus dem Link (civitai.red für NSFW-Modelle)
        url: f.downloadUrl.replace(/^https:\/\/[^/]+/, `https://${link.host}`),
        filename: sanitizeModelFilename(f.name) ?? f.name,
        sizeBytes: Math.round(f.sizeKB * 1024),
        type: civitaiType(modelType, f.type, v.baseModel),
        label: `${f.type}${f.primary ? " (Haupt-Datei)" : ""}`,
        primary: !!f.primary,
      })),
    };
  }

  // Hugging Face / direkt: Größe per HEAD ermitteln
  let sizeBytes: number | null = null;
  try {
    const headers: Record<string, string> = {};
    if (link.kind === "huggingface" && config.hfToken) headers.authorization = `Bearer ${config.hfToken}`;
    const res = await fetch(link.url, { method: "HEAD", headers, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const len = Number(res.headers.get("x-linked-size") || res.headers.get("content-length"));
    if (Number.isFinite(len) && len > 0) sizeBytes = len;
    if (res.status === 401 || res.status === 403) throw new Error(`Kein Zugriff (${res.status}) – HF_TOKEN gesetzt bzw. Lizenz akzeptiert?`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Kein Zugriff")) throw err;
  }
  return {
    source: link.kind,
    title: link.filename,
    tokenMissing: link.kind === "huggingface" && !config.hfToken,
    files: [
      {
        url: link.url,
        filename: sanitizeModelFilename(link.filename) ?? link.filename,
        sizeBytes,
        type: guessTypeFromPath(new URL(link.url).pathname),
        label: link.kind === "huggingface" ? "Hugging Face" : "Direkter Link",
        primary: true,
      },
    ],
  };
}

// --- Downloads ------------------------------------------------------------------------

export interface DownloadJob {
  id: string;
  filename: string;
  type: ModelType;
  folder: string;
  status: "running" | "done" | "error" | "cancelled";
  received: number;
  total: number | null;
  speed: number;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

const g = globalThis as unknown as { __podDownloads?: Map<string, { job: DownloadJob; abort: AbortController }> };
const jobs = (g.__podDownloads ??= new Map());

export function listDownloads(): DownloadJob[] {
  return [...jobs.values()].map((j) => j.job).sort((a, b) => b.startedAt - a.startedAt);
}

export function cancelDownload(id: string) {
  const entry = jobs.get(id);
  if (!entry) return;
  if (entry.job.status === "running") entry.abort.abort();
  else jobs.delete(id);
}

function authedUrl(raw: string): { url: string; headers: Record<string, string> } {
  const u = new URL(raw);
  const headers: Record<string, string> = {};
  if (/(^|\.)civitai\.(com|red|green)$/i.test(u.hostname) && config.civitaiToken) {
    // Token in der URL – ein Header geht beim Redirect zum Speicher verloren
    u.searchParams.set("token", config.civitaiToken);
  } else if (/(^|\.)huggingface\.co$/i.test(u.hostname) && config.hfToken) {
    headers.authorization = `Bearer ${config.hfToken}`;
  }
  return { url: u.toString(), headers };
}

/** Ein Unterordner im Modellordner (z. B. „MiniMaxH3“) – nur ein Segment aus Buchstaben, Ziffern, _ und - */
export function cleanSubfolder(sub: unknown): string {
  return typeof sub === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(sub) ? sub : "";
}

export async function startDownload(input: { url: string; type: ModelType; filename: string; sizeBytes?: number | null; subfolder?: string }): Promise<DownloadJob> {
  const filename = sanitizeModelFilename(input.filename);
  if (!filename) throw new Error(`Ungültiger Dateiname „${input.filename}“ (Endung .safetensors/.pth/… nötig)`);
  if (!MODEL_TYPES[input.type]) throw new Error("Unbekannter Typ");
  const base = MODEL_TYPES[input.type].folder;
  const sub = cleanSubfolder(input.subfolder);
  const folder = sub ? `${base}/${sub}` : base;
  const dir = path.join(config.modelsDir, base, sub);
  const dest = path.join(dir, filename);
  if (!dest.startsWith(path.join(config.modelsDir, base) + path.sep)) throw new Error("Ungültiger Pfad");

  await fs.mkdir(dir, { recursive: true });
  if (await fs.stat(dest).then(() => true, () => false)) throw new Error(`${folder}/${filename} gibt es schon`);
  // Liegt die Datei schon direkt im Hauptordner, nicht noch einmal in den Unterordner laden
  if (sub && (await fs.stat(path.join(config.modelsDir, base, filename)).then(() => true, () => false))) throw new Error(`${base}/${filename} gibt es schon`);
  for (const { job } of jobs.values())
    if (job.status === "running" && job.folder === folder && job.filename === filename) throw new Error("Läuft schon");

  if (input.sizeBytes) {
    const st = await fs.statfs(dir);
    const free = st.bavail * st.bsize;
    if (free < input.sizeBytes * 1.05)
      throw new Error(`Zu wenig Speicher: ${(free / 1e9).toFixed(1)} GB frei, ${(input.sizeBytes / 1e9).toFixed(1)} GB nötig`);
  }

  const job: DownloadJob = {
    id: randomUUID().slice(0, 8),
    filename,
    type: input.type,
    folder,
    status: "running",
    received: 0,
    total: input.sizeBytes ?? null,
    speed: 0,
    startedAt: Date.now(),
  };
  const abort = new AbortController();
  jobs.set(job.id, { job, abort });
  run(job, input.url, dest, abort.signal).catch(() => {});
  return job;
}

// Zwei Wege: aria2c (auf dem Pod vom Setup installiert) mit 16 Verbindungen wie im Setup-Skript –
// eine einzelne Verbindung blieb auf Vast-Pods bei Hugging Face nach ~100 MB einfach stehen.
// Ohne aria2 (lokal): fetch mit Hänger-Erkennung, setzt nach 60 s ohne Daten fort.

let aria2Available: Promise<boolean> | null = null;
function hasAria2(): Promise<boolean> {
  aria2Available ??= new Promise((resolve) => {
    const p = spawn("aria2c", ["--version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("exit", (code) => resolve(code === 0));
  });
  return aria2Available;
}

const UNIT: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };
const toBytes = (n: string, unit: string) => Number(n) * (UNIT[unit] ?? 1);

/** Fortschritt aus der aria2-Ausgabe, z. B. „[#2089b0 400MiB/1.2GiB(32%) CN:16 DL:115MiB ETA:7s]“ */
export function parseAria2Progress(text: string): { received: number; total: number | null; speed: number } | null {
  const all = [...text.matchAll(/\[#\w+ ([\d.]+)(B|KiB|MiB|GiB|TiB)\/([\d.]+)(B|KiB|MiB|GiB|TiB)(?:\(\d+%\))?(?:[^\]]*?DL:([\d.]+)(B|KiB|MiB|GiB|TiB))?/g)];
  const m = all.at(-1);
  if (!m) return null;
  const total = toBytes(m[3], m[4]);
  return { received: toBytes(m[1], m[2]), total: total > 0 ? total : null, speed: m[5] ? toBytes(m[5], m[6]) : 0 };
}

const ARIA2_CODES: Record<string, string> = {
  "3": "Datei nicht gefunden (404)",
  "24": "Zugriff verweigert – Token fehlt/ungültig oder Modell braucht Login",
  "22": "Server antwortet unerwartet (z. B. zu viele Anfragen)",
  "19": "Name des Servers nicht auflösbar",
  "6": "Netzwerkfehler",
  "29": "Server überlastet oder vorübergehend nicht erreichbar",
};

/** Lesbare Fehlermeldung aus der aria2-Ausgabe (statt „see the log file“). */
export function aria2ErrorText(code: number | null, output: string): string {
  const codes = [...output.matchAll(/errorCode=(\d+)/g)].map((m) => m[1]);
  const c = codes.at(-1) ?? String(code ?? "");
  const detail = [...output.matchAll(/->\s*\[[^\]]*\]\s*errorCode=\d+\s*(.+)/g)].at(-1)?.[1]?.trim();
  const status = output.match(/status=(\d{3})/g)?.at(-1)?.slice(7);
  const parts = [ARIA2_CODES[c] ?? `aria2 Fehler ${c}`];
  if (status) parts.push(`HTTP ${status}`);
  if (detail && !parts.some((p) => p.includes(detail))) parts.push(detail.slice(0, 120));
  return parts.join(" – ");
}

class AuthError extends Error {}

/**
 * Civitai leitet auf einen signierten Speicher-Link um. Den einmal selbst holen und aria2 direkt
 * dorthin schicken: Sonst stellen 16 Verbindungen je Datei 16 Anfragen an Civitai, und bei mehreren
 * Dateien antwortet Civitai mit 429 (bei aria2 „Fehler 22“).
 */
async function storageUrl(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<string> {
  if (!/^https:\/\/([^/]+\.)?civitai\.(com|red|green)\//i.test(url)) return url;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    await res.body?.cancel().catch(() => {});
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) return new URL(loc, url).toString();
    if (res.status === 401 || res.status === 403)
      throw new AuthError(`Civitai verweigert den Download (HTTP ${res.status}) – CIVITAI_TOKEN fehlt/ungültig oder Modell braucht Login`);
    if (res.status === 404) throw new AuthError("Civitai: Datei/Version nicht gefunden (404)");
    if (res.status === 429 && attempt < 5) {
      await new Promise((r) => setTimeout(r, 5000 * attempt));
      continue;
    }
    if (res.ok) return url;
    throw new Error(`Civitai antwortet mit HTTP ${res.status}`);
  }
}

async function viaAria2(job: DownloadJob, rawUrl: string, part: string, signal: AbortSignal) {
  const authed = authedUrl(rawUrl);
  const url = await storageUrl(authed.url, authed.headers, signal);
  // Signierte Speicher-Links vertragen keinen zusätzlichen Authorization-Header
  const headers = url === authed.url ? authed.headers : {};
  const args = [
    "-x16", "-s16", "-k1M", "-c",
    "--auto-file-renaming=false", "--allow-overwrite=true", "--file-allocation=none",
    "--max-tries=10", "--retry-wait=5", "--lowest-speed-limit=100K",
    "--summary-interval=1", "--console-log-level=warn", "--download-result=hide",
    "-d", path.dirname(part), "-o", path.basename(part),
    ...Object.entries(headers).map(([k, v]) => `--header=${k}: ${v}`),
    url,
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn("aria2c", args, { stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    let errors = "";
    const onData = (buf: Buffer) => {
      const text = buf.toString();
      tail = (tail + text).slice(-4000);
      if (/errorCode|status=/.test(text)) errors = (errors + text).slice(-4000);
      const p = parseAria2Progress(tail);
      if (p) {
        job.received = p.received;
        if (p.total) job.total = p.total;
        job.speed = p.speed;
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const kill = () => child.kill("SIGTERM");
    signal.addEventListener("abort", kill, { once: true });
    child.on("error", reject);
    child.on("exit", (code) => {
      signal.removeEventListener("abort", kill);
      if (signal.aborted) return reject(new Error("abgebrochen"));
      const out = errors || tail;
      // aria2 beendet sich bei manchen Fehlern mit 0 – dann zählt die Ausgabe
      if (code === 0 && !/errorCode=/.test(out)) return resolve();
      const err = aria2ErrorText(code, out);
      reject(/errorCode=24\b/.test(out) ? new AuthError(err) : new Error(err));
    });
  });
  const size = await fs.stat(part).then((st) => st.size, () => 0);
  job.received = size;
  job.total ??= size;
}

// Nicht zu viele Downloads gleichzeitig (Civitai drosselt sonst, und die Leitung teilt sich ohnehin)
const MAX_PARALLEL = 3;
let active = 0;
const waiting: (() => void)[] = [];
async function slot(signal: AbortSignal): Promise<() => void> {
  if (active >= MAX_PARALLEL)
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        const i = waiting.indexOf(go);
        if (i >= 0) waiting.splice(i, 1);
        reject(new Error("abgebrochen"));
      };
      waiting.push(go);
      signal.addEventListener("abort", stop, { once: true });
    });
  active++;
  return () => {
    active--;
    waiting.shift()?.();
  };
}

class StallError extends Error {}

/** Ein fetch-Versuch; setzt eine vorhandene .part-Datei fort. Wirft StallError nach 60 s ohne Daten. */
async function fetchOnce(job: DownloadJob, rawUrl: string, part: string, signal: AbortSignal) {
  const { url, headers } = authedUrl(rawUrl);
  const existing = await fs.stat(part).then((st) => st.size, () => 0);
  if (existing > 0) headers.range = `bytes=${existing}-`;
  const inner = new AbortController();
  const onAbort = () => inner.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  let stalled = false;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      inner.abort();
    }, 60_000);
  };
  try {
    arm();
    const res = await fetch(url, { headers, redirect: "follow", signal: inner.signal });
    if (!res.ok || !res.body) {
      const hint = res.status === 401 || res.status === 403 ? " – Token fehlt/ungültig oder Modell braucht Login" : "";
      throw new Error(`HTTP ${res.status}${hint}`);
    }
    const resumed = res.status === 206 && existing > 0;
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > 0) job.total = (resumed ? existing : 0) + len;
    job.received = resumed ? existing : 0;

    let windowStart = Date.now();
    let windowBytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        arm();
        job.received += chunk.length;
        windowBytes += chunk.length;
        const now = Date.now();
        if (now - windowStart >= 1000) {
          job.speed = (windowBytes / (now - windowStart)) * 1000;
          windowStart = now;
          windowBytes = 0;
        }
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
      counter,
      createWriteStream(part, { flags: resumed ? "a" : "w" }),
      { signal: inner.signal },
    );
  } catch (err) {
    if (stalled && !signal.aborted) throw new StallError("Download hängt");
    throw err;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function viaFetch(job: DownloadJob, rawUrl: string, part: string, signal: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fetchOnce(job, rawUrl, part, signal);
      if (job.total && job.received < job.total) throw new StallError("Verbindung vorzeitig zu");
      return;
    } catch (err) {
      if (!(err instanceof StallError) || attempt >= 6 || signal.aborted) throw err;
      job.speed = 0;
    }
  }
}

async function run(job: DownloadJob, rawUrl: string, dest: string, signal: AbortSignal) {
  const part = `${dest}.part`;
  let release: (() => void) | null = null;
  try {
    release = await slot(signal);
    if (await hasAria2()) {
      try {
        await viaAria2(job, rawUrl, part, signal);
      } catch (err) {
        if (signal.aborted || err instanceof AuthError) throw err;
        // aria2 gescheitert → einmal mit einer einzelnen Verbindung neu (aria2-Teildatei ist lückenhaft)
        await fs.rm(part, { force: true });
        await fs.rm(`${part}.aria2`, { force: true });
        job.received = 0;
        try {
          await viaFetch(job, rawUrl, part, signal);
        } catch (err2) {
          throw new Error(`${(err as Error).message}; zweiter Versuch: ${(err2 as Error).message}`);
        }
      }
    } else await viaFetch(job, rawUrl, part, signal);
    if (job.total && job.received < job.total) throw new Error("Download unvollständig – nochmal starten (setzt fort)");
    // Fehlerseite statt Modell?
    if (job.received < 100_000) {
      await fs.rm(part, { force: true });
      throw new Error("Antwort ist kein Modell (zu klein) – Token/Link prüfen");
    }
    await fs.rename(part, dest);
    job.status = "done";
    clearNodeInfoCache();
  } catch (err) {
    if (signal.aborted) {
      job.status = "cancelled";
      await fs.rm(part, { force: true }).catch(() => {});
      await fs.rm(`${part}.aria2`, { force: true }).catch(() => {});
    } else {
      job.status = "error";
      job.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    release?.();
    job.speed = 0;
    job.finishedAt = Date.now();
  }
}
