import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "./config";
import { getHistory } from "./history";
import { forgetMirroredMany, listMirrored, moveMirrored } from "./mirror";
import { serverMode } from "./podLink";
import { keepFavoriteFile } from "./favStore";
import { favKey, getFavorites, getJob, saveFavorites } from "./store";
import { cleanFolder, safeFolderName } from "../builders/common";
import { freeName } from "../check";
import { isCutFolder } from "../cut";
import { isHdFolder } from "../hd";
import { isStudioFolder } from "../studio";
import type { ImageSettings } from "../types";
import { listMedia, resolveOutputFile, resolveOutputFolder } from "./zip";

// Löschen in der Galerie: einzelne Dateien, ganze Ordner oder alles. Im Server-Modus bekommen
// gelöschte Dateien zusätzlich einen Vermerk, damit der Spiegel sie nicht wieder vom Pod holt.

export interface FileRef {
  filename: string;
  subfolder: string;
}

const MAX_FILES = 20_000;

export async function deleteFiles(list: FileRef[]): Promise<{ deleted: number; failed: string[]; keptFavorites: number }> {
  const failed: string[] = [];
  const done: FileRef[] = [];
  // Favoriten werden nie mitgelöscht: Datei wandert in den Favoriten-Speicher
  const favs = await getFavorites();
  const favByKey = new Map(favs.map((x) => [favKey(x), x]));
  let kept = 0;
  for (const f of list.slice(0, MAX_FILES)) {
    const abs = resolveOutputFile(f.subfolder ?? "", f.filename ?? "");
    if (!abs) {
      failed.push(`${f.subfolder}/${f.filename}: ungültig`);
      continue;
    }
    const fav = favByKey.get(favKey(f));
    if (fav && fav.type !== "favorite") {
      if (await keepFavoriteFile(f.subfolder, f.filename)) {
        fav.type = "favorite";
        kept++;
        done.push({ filename: f.filename, subfolder: f.subfolder });
      } else failed.push(`${f.subfolder}/${f.filename}: Favorit konnte nicht gesichert werden – nicht gelöscht`);
      continue;
    }
    try {
      await fs.unlink(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        failed.push(`${f.subfolder}/${f.filename}: ${(err as Error).message}`);
        continue;
      }
    }
    done.push({ filename: f.filename, subfolder: f.subfolder });
  }
  if (kept) await saveFavorites(favs);
  if (serverMode()) await forgetMirroredMany(done);
  return { deleted: done.length, failed, keptFavorites: kept };
}

/** Leere Unterordner entfernen (der Ordner selbst nur, wenn er nicht der Ausgabeordner ist). */
export async function pruneEmpty(dir: string, root: string) {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory()) await pruneEmpty(path.join(dir, e.name), root);
  if (dir !== root && !(await fs.readdir(dir).catch(() => ["x"])).length) await fs.rmdir(dir).catch(() => {});
}

/** Alle Bilder/Videos eines Ordners löschen. folder "" = die ganze Galerie (ohne den getrennten Bereich „KI Influencer“). */
export async function deleteFolder(folder: string): Promise<{ deleted: number; failed: string[]; keptFavorites: number }> {
  const { folders: _n, ...r } = await removeFolders([folder]);
  return r;
}

/** Mehrere Ordner auf einmal löschen ("" ist hier nicht erlaubt – dafür deleteFolder("")). */
export async function deleteFolders(folders: string[]): Promise<{ deleted: number; failed: string[]; keptFavorites: number; folders: number }> {
  const list = [...new Set((Array.isArray(folders) ? folders : []).map((f) => String(f ?? "").trim().replace(/^\/+|\/+$/g, "")))];
  if (!list.length) throw new Error("Keine Ordner gewählt");
  if (list.some((f) => !f || !resolveOutputFolder(f))) throw new Error("Ungültiger Ordner");
  return removeFolders(list);
}

async function removeFolders(folders: string[]) {
  // Unterordner eines ebenfalls gewählten Ordners nicht doppelt behandeln
  const inside = (s: string, f: string) => (f ? s === f || s.startsWith(f + "/") : !isStudioFolder(s));
  const top = folders.filter((f) => !folders.some((o) => o !== f && inside(f, o)));
  const dirs = top.map((f) => {
    const dir = resolveOutputFolder(f);
    if (!dir) throw new Error("Ungültiger Ordner");
    return dir;
  });
  const root = path.resolve(config.outputDir);
  const files: FileRef[] = [];
  for (const [i, dir] of dirs.entries())
    for (const m of await listMedia(dir)) {
      const subfolder = path.relative(root, path.dirname(m.abs)).split(path.sep).join("/");
      if (inside(subfolder, top[i])) files.push({ filename: path.basename(m.abs), subfolder });
    }
  // Server-Modus: auch Dateien, die nur auf dem Pod liegen (noch nicht kopiert), ausblenden
  if (serverMode()) {
    try {
      const live = (await getHistory(2000)).flatMap((e) => e.files.filter((f) => f.type === "output" && top.some((t) => inside(f.subfolder, t))));
      await forgetMirroredMany(live.map((f) => ({ filename: f.filename, subfolder: f.subfolder })));
    } catch {
      // Pod nicht erreichbar – dann gibt es auch nichts Neues zu holen
    }
  }
  const result = await deleteFiles(files);
  for (const dir of dirs) await pruneEmpty(dir, root);
  return { ...result, folders: top.length };
}

// --- Verschieben ----------------------------------------------------------------------

export class MoveError extends Error {}

/**
 * Bilder in einen anderen Galerie-Ordner legen (nur Server-Modus: dort ist der Spiegel-Index die
 * Quelle der Galerie und zieht mit – im Pod-Modus kennt ComfyUIs Verlauf nur den alten Platz).
 * Videos bleiben, wo sie sind: Schnitte und die Tagesordner hängen an ihrem Pfad. Favoriten ziehen mit.
 */
export async function moveFiles(list: FileRef[], folder: string): Promise<{ moved: number; failed: string[]; folder: string }> {
  if (!serverMode()) throw new MoveError("Verschieben geht nur im Server-Modus");
  const target = cleanFolder(folder);
  const dir = target ? resolveOutputFolder(target) : null;
  if (!target || !dir || isHdFolder(target) || isCutFolder(target) || isStudioFolder(target)) throw new MoveError("Ungültiger Ordnername");
  await fs.mkdir(dir, { recursive: true });
  const taken = new Set(await fs.readdir(dir).catch(() => [] as string[]));
  const favs = await getFavorites();
  const favByKey = new Map(favs.map((x) => [favKey(x), x]));
  const failed: string[] = [];
  let moved = 0;
  let favChanged = false;
  for (const f of list.slice(0, MAX_FILES)) {
    const src = resolveOutputFile(f.subfolder ?? "", f.filename ?? "");
    const name = `${f.subfolder}/${f.filename}`;
    if (!src || isHdFolder(f.subfolder) || isCutFolder(f.subfolder) || isStudioFolder(f.subfolder)) {
      failed.push(`${name}: ungültig`);
      continue;
    }
    if (f.subfolder === target) continue;
    const filename = freeName(f.filename, taken);
    const dest = path.join(dir, filename);
    try {
      try {
        await fs.rename(src, dest);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
        await fs.copyFile(src, dest);
        await fs.unlink(src);
      }
    } catch (err) {
      failed.push(`${name}: ${(err as NodeJS.ErrnoException).code === "ENOENT" ? "Datei nicht gefunden" : (err as Error).message}`);
      continue;
    }
    taken.add(filename);
    await moveMirrored(f, { subfolder: target, filename });
    const fav = favByKey.get(favKey(f));
    if (fav && fav.type !== "favorite") {
      fav.subfolder = target;
      fav.filename = filename;
      favChanged = true;
    }
    moved++;
  }
  if (favChanged) await saveFavorites(favs);
  // nichts angekommen → keinen leeren Ordner in der Galerie-Auswahl stehen lassen
  if (!moved) await fs.rmdir(dir).catch(() => {});
  return { moved, failed, folder: target };
}

export interface StraySet {
  /** Ordnername, wie er beim Generieren eingetippt wurde */
  name: string;
  /** Ordner, in den das Set gehört (umgeschriebener Name) */
  target: string;
  /** Ordner, in denen die Bilder jetzt liegen */
  from: string[];
  files: FileRef[];
}

// Je Job nur einmal nachsehen, welchen Ordner er haben wollte ("" = passt / unbekannt)
const g = globalThis as unknown as { __wantedFolder?: Map<string, string> };
const wantedFolder = (g.__wantedFolder ??= new Map());

/**
 * Sets, deren Ordnername früher verworfen wurde (Leerzeichen, Apostroph, Klammern …): Die Bilder
 * liegen im Standard-Ordner des Generators statt im eigenen. Erkannt an den gespeicherten
 * Job-Einstellungen – dort steht der Name noch so, wie er eingetippt wurde.
 */
export async function straySets(): Promise<StraySet[]> {
  if (!serverMode()) return [];
  // Jobs, bei denen der Ordner passt, sind gemerkt – für sie muss niemand mehr auf die Platte sehen
  const files = await listMirrored((m) => m.kind === "image" && wantedFolder.get(m.promptId) !== "" && !isHdFolder(m.subfolder) && !isCutFolder(m.subfolder) && !isStudioFolder(m.subfolder));
  const sets = new Map<string, StraySet>();
  for (let i = 0; i < files.length; i += 32) {
    await Promise.all(
      files.slice(i, i + 32).map(async (m) => {
        if (wantedFolder.has(m.promptId)) return;
        const job = await getJob(m.promptId);
        const raw = job?.kind === "image" ? String((job.settings as ImageSettings).folder ?? "").trim() : "";
        // nur Namen, die die alte Regel abgelehnt hat und die sich umschreiben lassen
        wantedFolder.set(m.promptId, raw && !safeFolderName(raw) && cleanFolder(raw) ? raw : "");
      }),
    );
  }
  for (const m of files) {
    const raw = wantedFolder.get(m.promptId);
    if (!raw) continue;
    const target = cleanFolder(raw);
    if (m.subfolder === target || m.subfolder.startsWith(target + "/")) continue;
    const set: StraySet = sets.get(target) ?? { name: raw, target, from: [], files: [] };
    if (!set.from.includes(m.subfolder)) set.from.push(m.subfolder);
    set.files.push({ filename: m.filename, subfolder: m.subfolder });
    sets.set(target, set);
  }
  return [...sets.values()];
}

/** Ein solches Set in seinen eigenen Ordner verschieben */
export async function moveStraySet(target: string): Promise<{ moved: number; failed: string[]; folder: string }> {
  const set = (await straySets()).find((s) => s.target === target);
  if (!set) throw new MoveError("Dieses Set liegt schon in seinem Ordner");
  return moveFiles(set.files, set.target);
}
