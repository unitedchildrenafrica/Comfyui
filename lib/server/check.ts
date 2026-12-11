import { promises as fs } from "node:fs";
import path from "node:path";
import { type CheckItem, type CheckSet, checkKind, cleanSetName, freeName } from "../check";
import { config } from "./config";
import { type FileRef, deleteFiles, pruneEmpty } from "./outputs";
import { favKey, getFavorites } from "./store";
import { listMedia, resolveOutputFile, resolveOutputFolder } from "./zip";

// Tab „Check“: DATA_DIR/check/<Set>/<Datei>. Fertige Sets werden aus der Galerie hierher verschoben
// und Bild für Bild aussortiert. ✗ legt die Datei in <Set>/.trash (Rückgängig möglich, nach 7 Tagen
// endgültig weg), ✓ merkt sie in <Set>/.state.json als behalten.

export const checkRoot = () => config.dataPath("check");
const TRASH = ".trash";
const STATE = ".state.json";
const TRASH_MAX_AGE_MS = 7 * 24 * 3600_000;

export class CheckError extends Error {}

function setDir(set: string): string {
  if (!set || cleanSetName(set) !== set) throw new CheckError("Ungültiger Set-Name");
  return path.join(checkRoot(), set);
}

const validFile = (file: string) => !!file && file === path.basename(file) && !file.startsWith(".") && !!checkKind(file);

/** Datei im Set (oder in dessen Papierkorb) – null, wenn der Name ungültig ist */
export function checkFilePath(set: string, file: string, trash = false): string | null {
  try {
    if (!validFile(file)) return null;
    return trash ? path.join(setDir(set), TRASH, file) : path.join(setDir(set), file);
  } catch {
    return null;
  }
}

// Schnelles Tippen schickt mehrere Aktionen fast gleichzeitig – je Set nacheinander abarbeiten
const queues = new Map<string, Promise<unknown>>();
function serial<T>(set: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(set) ?? Promise.resolve()).then(fn, fn);
  queues.set(
    set,
    run.catch(() => {}),
  );
  return run;
}

async function readKept(dir: string): Promise<Set<string>> {
  try {
    const s = JSON.parse(await fs.readFile(path.join(dir, STATE), "utf8")) as { kept?: unknown };
    return new Set(Array.isArray(s.kept) ? s.kept.map(String) : []);
  } catch {
    return new Set();
  }
}

async function writeKept(dir: string, kept: Set<string>) {
  const tmp = path.join(dir, `${STATE}.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify({ kept: [...kept] }));
  await fs.rename(tmp, path.join(dir, STATE));
}

async function mediaIn(dir: string): Promise<{ name: string; kind: "image" | "video"; size: number; mtime: number }[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const kind = checkKind(name);
    if (!kind || name.startsWith(".")) continue;
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (st?.isFile()) out.push({ name, kind, size: st.size, mtime: st.mtimeMs });
  }
  // bild_2 vor bild_10
  return out.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
}

async function purgeOldTrash(dir: string) {
  const trash = path.join(dir, TRASH);
  for (const f of await mediaIn(trash)) if (Date.now() - f.mtime > TRASH_MAX_AGE_MS) await fs.unlink(path.join(trash, f.name)).catch(() => {});
}

export async function listSets(): Promise<CheckSet[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(checkRoot(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: CheckSet[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || cleanSetName(e.name) !== e.name) continue;
    const dir = path.join(checkRoot(), e.name);
    await purgeOldTrash(dir);
    const files = await mediaIn(dir);
    const kept = await readKept(dir);
    const st = await fs.stat(dir);
    out.push({
      name: e.name,
      count: files.length,
      bytes: files.reduce((s, f) => s + f.size, 0),
      kept: files.filter((f) => kept.has(f.name)).length,
      trash: (await mediaIn(path.join(dir, TRASH))).length,
      cover: files.find((f) => f.kind === "image")?.name ?? null,
      updatedAt: st.mtimeMs,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listItems(set: string): Promise<{ items: CheckItem[]; trash: number }> {
  const dir = setDir(set);
  await fs.access(dir).catch(() => {
    throw new CheckError(`Set „${set}“ gibt es nicht`);
  });
  const kept = await readKept(dir);
  const items = (await mediaIn(dir)).map((f) => ({ name: f.name, kind: f.kind, size: f.size, kept: kept.has(f.name) }));
  return { items, trash: (await mediaIn(path.join(dir, TRASH))).length };
}

async function moveFile(src: string, dest: string, copy: boolean) {
  if (copy) return fs.copyFile(src, dest);
  try {
    await fs.rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    // anderes Dateisystem → kopieren, das Original löscht deleteFiles gleich danach
    await fs.copyFile(src, dest);
  }
}

/**
 * Aus der Galerie nach Check verschieben: ganze Ordner (jeder wird ein Set, „wai/x“ → „wai_x“) und/oder
 * einzelne Dateien in das Set `name`. Favoriten bleiben zusätzlich unter ⭐ erhalten (wie beim Löschen).
 */
export async function moveToCheck(input: { folders?: string[]; files?: FileRef[]; name?: string }): Promise<{ sets: string[]; moved: number; failed: string[] }> {
  const root = path.resolve(config.outputDir);
  const plan: { set: string; ref: FileRef; abs: string }[] = [];
  const folderDirs: string[] = [];

  const folders = [...new Set((input.folders ?? []).map((f) => String(f ?? "").trim().replace(/^\/+|\/+$/g, "")))];
  // Unterordner eines ebenfalls gewählten Ordners gehören zu dessen Set
  const top = folders.filter((f) => !folders.some((o) => o !== f && f.startsWith(o + "/")));
  for (const folder of top) {
    const dir = folder ? resolveOutputFolder(folder) : null;
    const set = cleanSetName(folder);
    if (!dir || !set) throw new CheckError(`Ungültiger Ordner „${folder}“`);
    folderDirs.push(dir);
    for (const m of await listMedia(dir)) {
      if (!checkKind(m.abs)) continue;
      plan.push({ set, abs: m.abs, ref: { filename: path.basename(m.abs), subfolder: path.relative(root, path.dirname(m.abs)).split(path.sep).join("/") } });
    }
  }

  if (input.files?.length) {
    const set = cleanSetName(input.name ?? "");
    if (!set) throw new CheckError("Name für das Set fehlt");
    for (const f of input.files) {
      const abs = resolveOutputFile(f.subfolder ?? "", f.filename ?? "");
      if (abs && checkKind(abs)) plan.push({ set, abs, ref: { filename: f.filename, subfolder: f.subfolder ?? "" } });
    }
  }
  if (!plan.length) throw new CheckError("Keine Bilder oder Videos zum Verschieben gefunden");

  const favs = new Map((await getFavorites()).map((x) => [favKey(x), x]));
  const failed: string[] = [];
  const done: FileRef[] = [];
  const sets = [...new Set(plan.map((p) => p.set))];
  for (const set of sets) {
    await serial(set, async () => {
      const dir = setDir(set);
      await fs.mkdir(dir, { recursive: true });
      const taken = new Set([...(await mediaIn(dir)), ...(await mediaIn(path.join(dir, TRASH)))].map((f) => f.name));
      for (const p of plan.filter((x) => x.set === set)) {
        const name = freeName(p.ref.filename, taken);
        const fav = favs.get(favKey(p.ref));
        try {
          // Favorit: kopieren – das Original wandert gleich in den Favoriten-Speicher
          await moveFile(p.abs, path.join(dir, name), !!fav && fav.type !== "favorite");
          taken.add(name);
          done.push(p.ref);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") failed.push(`${p.ref.subfolder}/${p.ref.filename}: ${(err as Error).message}`);
        }
      }
    });
  }
  // Galerie-Buchführung wie beim Löschen: Reste entfernen, Favoriten sichern, Spiegel-Vermerk
  // (sonst holt der Server die Dateien wieder vom Pod)
  const r = await deleteFiles(done);
  failed.push(...r.failed);
  for (const dir of folderDirs) await pruneEmpty(dir, root);
  return { sets, moved: done.length, failed };
}

/** ✓ behalten */
export function keepItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    if (!abs || !(await fs.stat(abs).then((s) => s.isFile(), () => false))) throw new CheckError("Datei gibt es nicht mehr");
    const dir = setDir(set);
    const kept = await readKept(dir);
    kept.add(file);
    await writeKept(dir, kept);
  });
}

/** ✗ aussortieren: in den Papierkorb des Sets */
export function dropItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    const dest = checkFilePath(set, file, true);
    if (!abs || !dest) throw new CheckError("Ungültige Datei");
    await fs.mkdir(path.dirname(dest), { recursive: true });
    try {
      await fs.rename(abs, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CheckError("Datei gibt es nicht mehr");
      throw err;
    }
    // Zeitpunkt des Aussortierens – danach richtet sich das automatische Leeren
    const now = new Date();
    await fs.utimes(dest, now, now).catch(() => {});
    const dir = setDir(set);
    const kept = await readKept(dir);
    if (kept.delete(file)) await writeKept(dir, kept);
  });
}

/** Rückgängig: aus dem Papierkorb zurückholen bzw. ✓ wieder aufheben */
export function undoItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    const trashed = checkFilePath(set, file, true);
    if (!abs || !trashed) throw new CheckError("Ungültige Datei");
    await fs.rename(trashed, abs).catch((err) => {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    });
    const dir = setDir(set);
    const kept = await readKept(dir);
    if (kept.delete(file)) await writeKept(dir, kept);
  });
}

/** Nochmal prüfen: alle ✓ aufheben (Papierkorb bleibt) */
export function resetSet(set: string) {
  return serial(set, () => writeKept(setDir(set), new Set()));
}

/** Papierkorb des Sets endgültig leeren */
export function purgeTrash(set: string) {
  return serial(set, async () => {
    const trash = path.join(setDir(set), TRASH);
    const n = (await mediaIn(trash)).length;
    await fs.rm(trash, { recursive: true, force: true });
    return n;
  });
}

/** Ganzes Set löschen (inkl. Papierkorb) */
export function deleteSet(set: string) {
  return serial(set, () => fs.rm(setDir(set), { recursive: true, force: true }));
}

/** Dateien des Sets für die ZIP (ohne Papierkorb) */
export async function setFiles(set: string): Promise<{ abs: string; rel: string; size: number }[]> {
  const dir = setDir(set);
  return (await mediaIn(dir)).map((f) => ({ abs: path.join(dir, f.name), rel: `${set}/${f.name}`, size: f.size }));
}
