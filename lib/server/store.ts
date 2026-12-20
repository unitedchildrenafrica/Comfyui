import { promises as fs } from "node:fs";
import path from "node:path";
import { config } from "./config";
import { ANIMA_TURBO, ANIMA_TURBO_OLD, builtinPresets, DEFAULT_NEGATIVE } from "../defaults";
import type { BatchRecord, ImageSettings, JobRecord } from "../types";
import { type AnimateTemplate, builtinAnimateTemplates } from "../animate";

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 1));
  await fs.rename(tmp, file);
}

const safeId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id);

// --- Jobs ---------------------------------------------------------------------------

export async function saveJob(job: JobRecord) {
  await writeJson(config.dataPath("jobs", `${job.promptId}.json`), job);
}

export async function getJob(promptId: string): Promise<JobRecord | null> {
  if (!safeId(promptId)) return null;
  return readJson<JobRecord | null>(config.dataPath("jobs", `${promptId}.json`), null);
}

export async function getJobs(ids: string[]): Promise<Record<string, JobRecord>> {
  const out: Record<string, JobRecord> = {};
  await Promise.all(
    ids.map(async (id) => {
      const job = await getJob(id);
      if (job) out[id] = job;
    }),
  );
  return out;
}

// --- Batches ------------------------------------------------------------------------

export async function saveBatch(batch: BatchRecord) {
  await writeJson(config.dataPath("batches", `${batch.id}.json`), batch);
}

export async function getBatch(id: string): Promise<BatchRecord | null> {
  if (!safeId(id)) return null;
  return readJson<BatchRecord | null>(config.dataPath("batches", `${id}.json`), null);
}

// Batch-Dateien ändern sich nach dem Schreiben nicht mehr → jede nur einmal lesen
const gb = globalThis as unknown as { __batchPos?: { seen: Set<string>; pos: Map<string, { id: string; pos: number }> } };
const batchPos = (gb.__batchPos ??= { seen: new Set(), pos: new Map() });

/** prompt_id → Batch und Platz darin (für die Reihenfolge in der Galerie) */
export async function batchPositions(): Promise<Map<string, { id: string; pos: number }>> {
  let names: string[];
  try {
    names = (await fs.readdir(config.dataPath("batches"))).filter((n) => n.endsWith(".json"));
  } catch {
    return batchPos.pos;
  }
  const fresh = names.filter((n) => !batchPos.seen.has(n));
  for (let i = 0; i < fresh.length; i += 32) {
    await Promise.all(
      fresh.slice(i, i + 32).map(async (name) => {
        const b = await readJson<BatchRecord | null>(config.dataPath("batches", name), null);
        // halb geschriebene Datei: beim nächsten Mal noch einmal versuchen
        if (!b || !Array.isArray(b.promptIds)) return;
        batchPos.seen.add(name);
        b.promptIds.forEach((id, pos) => batchPos.pos.set(String(id), { id: String(b.id), pos }));
      }),
    );
  }
  return batchPos.pos;
}

// --- Presets ------------------------------------------------------------------------

type Presets = Record<string, ImageSettings>;

/** Eingebaute Presets, die es schon vor der Liste „schon angeboten“ gab */
const ORIGINAL_BUILTINS = ["WAI v10", "WAI v17", "Nova 3DCG", "Pony", "Aniverse Pony"];

export async function getPresets(): Promise<Presets> {
  const file = config.dataPath("presets.json");
  const seenFile = config.dataPath("presets-builtins-seen.json");
  const existing = await readJson<Presets | null>(file, null);
  if (!existing) {
    const initial = builtinPresets();
    await writeJson(file, initial).catch(() => {});
    await writeJson(seenFile, Object.keys(initial)).catch(() => {});
    return initial;
  }
  // Anima Turbo v1.0 lädt das Pod-Setup nicht mehr → Presets mit der alten Datei auf v1.2 umstellen
  // (v1.2 ist auf 8 Schritte trainiert; unveränderte 10 Schritte mit anpassen)
  let migrated = false;
  for (const p of Object.values(existing)) {
    if (p?.unet !== ANIMA_TURBO_OLD) continue;
    p.unet = ANIMA_TURBO;
    if (p.steps === 10) p.steps = 8;
    migrated = true;
  }
  // Neue eingebaute Presets einmalig ergänzen – selbst gelöschte kommen nicht zurück
  const seen = new Set(await readJson<string[]>(seenFile, ORIGINAL_BUILTINS));
  const added = Object.entries(builtinPresets()).filter(([name]) => !seen.has(name));
  if (!added.length) {
    if (migrated) await writeJson(file, existing).catch(() => {});
    return existing;
  }
  for (const [name, settings] of added) {
    if (!existing[name]) existing[name] = settings;
    seen.add(name);
  }
  await writeJson(file, existing).catch(() => {});
  await writeJson(seenFile, [...seen]).catch(() => {});
  return existing;
}

export async function savePreset(name: string, settings: ImageSettings) {
  const presets = await getPresets();
  presets[name] = settings;
  await writeJson(config.dataPath("presets.json"), presets);
}

export async function deletePreset(name: string) {
  const presets = await getPresets();
  delete presets[name];
  await writeJson(config.dataPath("presets.json"), presets);
}

// --- App-Einstellungen --------------------------------------------------------------

export interface AppSettings {
  folders: { wai: string; pony: string; anima: string; krea2: string };
  defaultNegative: string;
}

const DEFAULT_APP_SETTINGS: AppSettings = {
  folders: { wai: "wai", pony: "pony", anima: "anima", krea2: "krea2" },
  defaultNegative: DEFAULT_NEGATIVE,
};

export async function getAppSettings(): Promise<AppSettings> {
  const s = await readJson<Partial<AppSettings>>(config.dataPath("settings.json"), {});
  return { ...DEFAULT_APP_SETTINGS, ...s, folders: { ...DEFAULT_APP_SETTINGS.folders, ...s.folders } };
}

export async function saveAppSettings(s: AppSettings) {
  await writeJson(config.dataPath("settings.json"), s);
}

// --- Favoriten (geordnete Liste, Reihenfolge änderbar) ---------------------------------

export interface FavoriteItem {
  filename: string;
  subfolder: string;
  type: string;
  kind: "image" | "video";
  promptId: string;
  label: string;
  timestamp: number;
  [key: string]: unknown;
}

export const favKey = (f: { filename: string; subfolder: string }) => `${f.subfolder}/${f.filename}`;

export async function getFavorites(): Promise<FavoriteItem[]> {
  const list = await readJson<FavoriteItem[]>(config.dataPath("favorites.json"), []);
  return Array.isArray(list) ? list : [];
}

export async function saveFavorites(list: FavoriteItem[]) {
  // doppelte Einträge entfernen, Reihenfolge beibehalten
  const seen = new Set<string>();
  // Liegt ein Favorit schon im Favoriten-Speicher, bleibt das so – auch wenn der Browser noch den alten Stand schickt
  const stored = new Set((await getFavorites()).filter((f) => f.type === "favorite").map(favKey));
  const clean = list
    .filter((f) => f?.filename && !seen.has(favKey(f)) && seen.add(favKey(f)))
    .map((f) => (stored.has(favKey(f)) ? { ...f, type: "favorite" } : f));
  await writeJson(config.dataPath("favorites.json"), clean);
  return clean;
}

export async function removeFavorite(f: { filename: string; subfolder: string }) {
  const list = await getFavorites();
  const next = list.filter((x) => favKey(x) !== favKey(f));
  if (next.length !== list.length) await saveFavorites(next);
}

export async function removeFavorites(list: { filename: string; subfolder: string }[]) {
  if (!list.length) return;
  const gone = new Set(list.map(favKey));
  const favs = await getFavorites();
  const next = favs.filter((x) => !gone.has(favKey(x)));
  if (next.length !== favs.length) await saveFavorites(next);
}

// --- Animieren: Vorlagen (Pose → Bewegung) --------------------------------------------

export async function getAnimateTemplates(): Promise<AnimateTemplate[]> {
  const list = await readJson<AnimateTemplate[] | null>(config.dataPath("animate-templates.json"), null);
  if (Array.isArray(list)) return list;
  const initial = builtinAnimateTemplates();
  await writeJson(config.dataPath("animate-templates.json"), initial).catch(() => {});
  return initial;
}

export async function saveAnimateTemplates(list: AnimateTemplate[]) {
  await writeJson(config.dataPath("animate-templates.json"), list);
}
