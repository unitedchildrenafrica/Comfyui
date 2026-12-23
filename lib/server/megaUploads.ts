import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { MEGA_HISTORY_MAX, type MegaUpload, cleanMegaName, megaActive } from "../mega";
import { config } from "./config";

// Uploads zu Mega laufen im Server-Prozess, einer nach dem anderen – unabhängig davon, ob der Browser
// noch offen ist. Der Verlauf (mit den Freigabe-Links) liegt in DATA_DIR/mega-uploads.json.

/** Ein Ordner bei Mega, in den hochgeladen wird */
export interface MegaTarget {
  /** Liegt dort schon eine Datei mit diesem Namen? */
  has(name: string): boolean;
  put(name: string, data: Buffer | { path: string; size: number }, onBytes?: (n: number) => void): Promise<void>;
  /** Freigabe-Link des Ordners (legt die Freigabe an, falls es noch keine gibt) */
  link(): Promise<string>;
}

export interface UploadFile {
  abs: string;
  name: string;
  size: number;
}

export interface UploadDeps {
  /** Ordner `name` im Zielordner öffnen bzw. anlegen */
  open: (parentId: string | null, name: string) => Promise<MegaTarget>;
  /** Wasserzeichen auf ein Bild rechnen (nur bei wm) */
  apply?: (abs: string) => Promise<{ data: Buffer }>;
}

interface Job {
  upload: MegaUpload;
  files: UploadFile[];
  deps: UploadDeps;
}

interface State {
  list: MegaUpload[] | null;
  queue: Job[];
  cancel: Set<string>;
  work: Promise<void> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
}

const g = globalThis as unknown as { __megaUploads?: State };
const st = (g.__megaUploads ??= { list: null, queue: [], cancel: new Set(), work: null, saveTimer: null });

const IMAGE = /\.(png|jpe?g|webp)$/i;
const file = () => config.dataPath("mega-uploads.json");

async function list(): Promise<MegaUpload[]> {
  if (!st.list) {
    let saved: MegaUpload[] = [];
    try {
      const raw = JSON.parse(await fs.readFile(file(), "utf8"));
      if (Array.isArray(raw)) saved = raw;
    } catch {}
    // Was beim letzten Lauf des Servers noch unterwegs war, läuft nicht mehr
    for (const u of saved) {
      if (megaActive(u)) {
        u.status = "cancelled";
        u.error = "Server wurde neu gestartet – nochmal starten setzt den Upload fort";
        u.finishedAt ??= Date.now();
      }
    }
    st.list ??= saved;
  }
  return st.list;
}

async function save() {
  if (!st.list) return;
  const target = file();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(st.list, null, 1));
  await fs.rename(tmp, target);
}

function saveSoon() {
  if (st.saveTimer) return;
  st.saveTimer = setTimeout(() => {
    st.saveTimer = null;
    save().catch((err) => console.error("[mega] Verlauf speichern:", err));
  }, 500);
  st.saveTimer.unref?.();
}

/** Ausstehendes Speichern sofort erledigen */
export async function flushMegaUploads() {
  if (st.saveTimer) clearTimeout(st.saveTimer);
  st.saveTimer = null;
  await save();
}

/** Ein Set im Check heißt jetzt anders (umbenannt oder in ein anderes gelegt): Uploads daraus zeigen auf das neue */
export async function retargetUploads(from: string, to: string) {
  let changed = false;
  for (const u of await list()) {
    if (u.set === from) {
      u.set = to;
      changed = true;
    }
  }
  if (changed) saveSoon();
}

/** Nur für Tests: Zustand vergessen, beim nächsten Zugriff neu von der Platte lesen */
export function resetMegaUploads() {
  if (st.saveTimer) clearTimeout(st.saveTimer);
  Object.assign(st, { list: null, queue: [], cancel: new Set(), work: null, saveTimer: null });
}

/** Wartet, bis gerade nichts mehr hochgeladen wird */
export async function idle() {
  while (st.work) await st.work;
}

export async function listUploads(): Promise<MegaUpload[]> {
  return (await list()).map((u) => ({ ...u, failed: [...u.failed] }));
}

export async function startUpload(input: { name: string; targetId: string | null; targetPath: string; files: UploadFile[]; wm: boolean; customer?: string; set?: string }, deps: UploadDeps): Promise<MegaUpload> {
  const name = cleanMegaName(input.name);
  if (!name) throw new Error("Name für den Mega-Ordner fehlt");
  if (!input.files.length) throw new Error("Das Set ist leer");
  const all = await list();
  const upload: MegaUpload = {
    id: randomUUID(),
    name,
    targetId: input.targetId || null,
    targetPath: String(input.targetPath ?? "").slice(0, 500),
    total: input.files.length,
    done: 0,
    skipped: 0,
    bytes: input.files.reduce((s, f) => s + f.size, 0),
    bytesDone: 0,
    status: "queued",
    failed: [],
    wm: !!input.wm,
    ...(input.customer ? { customer: input.customer } : {}),
    ...(input.set ? { set: input.set } : {}),
    createdAt: Date.now(),
  };
  all.unshift(upload);
  trim(all);
  st.queue.push({ upload, files: [...input.files], deps });
  saveSoon();
  const snapshot = { ...upload, failed: [] };
  st.work ??= work();
  return snapshot;
}

/** Verlauf begrenzen (älteste zuerst weg) – laufende und wartende bleiben in jedem Fall */
function trim(all: MegaUpload[]) {
  for (let i = all.length - 1; i >= 0 && all.length > MEGA_HISTORY_MAX; i--) if (!megaActive(all[i])) all.splice(i, 1);
}

/** Abbrechen: wartende sofort, der laufende nach der aktuellen Datei */
export async function cancelUpload(id: string): Promise<boolean> {
  const u = (await list()).find((x) => x.id === id);
  if (!u || !megaActive(u)) return false;
  const waiting = st.queue.findIndex((j) => j.upload.id === id);
  if (waiting >= 0) {
    st.queue.splice(waiting, 1);
    finish(u, "cancelled");
  } else st.cancel.add(id);
  return true;
}

/** Aus dem Verlauf nehmen (bei Mega bleibt alles) – nicht, solange er läuft oder wartet */
export async function forgetUpload(id: string): Promise<boolean> {
  const all = await list();
  const i = all.findIndex((x) => x.id === id);
  if (i < 0 || megaActive(all[i])) return false;
  all.splice(i, 1);
  saveSoon();
  return true;
}

function finish(u: MegaUpload, status: MegaUpload["status"], error?: string) {
  u.status = status;
  if (error) u.error = error;
  u.finishedAt = Date.now();
  st.cancel.delete(u.id);
  if (st.list) trim(st.list);
  saveSoon();
  // im Server-Log nachvollziehbar (journalctl -u pod-frontend | grep "\[mega\]")
  console.log(`[mega] Upload „${u.name}“ ${status}: ${u.done} hochgeladen, ${u.skipped} schon da, ${u.failed.length} fehlgeschlagen von ${u.total}${u.error ? ` – ${u.error}` : ""}${u.failed.length ? ` – z. B. ${u.failed[0]}` : ""}`);
}

async function work() {
  try {
    for (let job = st.queue.shift(); job; job = st.queue.shift()) {
      try {
        await run(job);
      } catch (err) {
        finish(job.upload, "error", (err as Error).message || String(err));
      }
    }
  } finally {
    st.work = null;
  }
}

/**
 * So viele Dateien eines Sets gehen gleichzeitig hoch. Jede Datei kostet bei Mega mehrere Anfragen
 * (Adresse holen, Teile senden, Vorschaubilder, eintragen) – nacheinander wartet der Server dabei fast
 * nur auf Antworten. MEGA_PARALLEL=1 stellt auf „eine nach der anderen“ zurück.
 */
function parallel(): number {
  const n = Number(process.env.MEGA_PARALLEL);
  return Number.isInteger(n) && n >= 1 && n <= 8 ? n : 4;
}

async function run({ upload: u, files, deps }: Job) {
  u.status = "running";
  saveSoon();
  console.log(`[mega] Upload „${u.name}“ startet: ${files.length} Dateien, ${Math.round(u.bytes / 1e6)} MB${u.wm ? ", mit Wasserzeichen" : ""}`);
  const target = await deps.open(u.targetId, u.name);
  const claimed = new Set<string>();
  let next = 0;
  let fatal: unknown = null;

  const send = async (f: UploadFile) => {
    // was diese Datei schon zum Fortschritt beigetragen hat
    let counted = 0;
    try {
      let data: Buffer | { path: string; size: number };
      if (u.wm && IMAGE.test(f.name)) {
        if (!deps.apply) throw new Error("Wasserzeichen nicht verfügbar");
        // Schlägt das Wasserzeichen fehl, geht das Bild NICHT ohne hoch – der Ordner ist für Kunden
        data = (await deps.apply(f.abs)).data;
      } else {
        const stat = await fs.stat(f.abs);
        data = { path: f.abs, size: stat.size };
      }
      await target.put(f.name, data, (n) => {
        counted += n;
        u.bytesDone += n;
      });
      u.done++;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      u.failed.push(`${f.name}: ${e.code === "ENOENT" ? "Datei gibt es nicht mehr" : e.message || String(err)}`);
      // Sitzung weg / Speicher voll: Weitermachen bringt nichts
      if ((err as { fatal?: boolean }).fatal) fatal ??= err;
    }
    // unabhängig von der tatsächlich gesendeten Größe (Wasserzeichen) zählt die Datei als ganz erledigt
    u.bytesDone += f.size - counted;
    saveSoon();
  };

  /** Eine Spur: nimmt sich die nächste Datei, bis keine mehr da ist, abgebrochen wurde oder nichts mehr geht */
  const lane = async () => {
    while (!fatal && !st.cancel.has(u.id)) {
      const f = files[next++];
      if (!f) return;
      if (claimed.has(f.name) || target.has(f.name)) {
        u.skipped++;
        u.bytesDone += f.size;
        continue;
      }
      claimed.add(f.name);
      await send(f);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel(), files.length) }, lane));
  if (fatal) throw fatal;
  if (st.cancel.has(u.id)) return finish(u, "cancelled");
  if (u.done + u.skipped === 0) return finish(u, "error", `Keine Datei hochgeladen: ${u.failed[0] ?? "unbekannter Fehler"}`);
  // Link erst jetzt – der Kunde soll kein halbes Set sehen
  u.link = await target.link();
  finish(u, "done");
}
