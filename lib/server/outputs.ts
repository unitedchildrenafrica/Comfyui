import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "./config";
import { getHistory } from "./history";
import { forgetMirroredMany } from "./mirror";
import { serverMode } from "./podLink";
import { keepFavoriteFile } from "./favStore";
import { favKey, getFavorites, saveFavorites } from "./store";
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

/** Alle Bilder/Videos eines Ordners löschen. folder "" = die ganze Galerie. */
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
  const inside = (s: string, f: string) => !f || s === f || s.startsWith(f + "/");
  const top = folders.filter((f) => !folders.some((o) => o !== f && inside(f, o)));
  const dirs = top.map((f) => {
    const dir = resolveOutputFolder(f);
    if (!dir) throw new Error("Ungültiger Ordner");
    return dir;
  });
  const root = path.resolve(config.outputDir);
  const files: FileRef[] = [];
  for (const dir of dirs)
    for (const m of await listMedia(dir))
      files.push({ filename: path.basename(m.abs), subfolder: path.relative(root, path.dirname(m.abs)).split(path.sep).join("/") });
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
