import { promises as fs } from "node:fs";
import path from "node:path";
import { cleanLibrary, cleanPick } from "../refLibrary";
import type { LibRef } from "../types";
import { config } from "./config";

// Ref-Bibliothek für H3: alle Referenzen mit Namen und Ordner, auf dem Server gespeichert (Handy und
// Laptop sehen dieselbe, und sie überlebt einen Pod-Wechsel). Einzelnutzer: letzte Änderung gewinnt.
// Die Dateien selbst liegen wie bei den Ref-Tabs in DATA_DIR/refs bzw. im input-Ordner des Pods.

export interface RefLibraryData {
  items: LibRef[];
  /** angetippte Auswahl (IDs, Reihenfolge = Tag-Nummer) */
  pick: string[];
  updatedAt: number;
}

const file = () => config.dataPath("ref-library.json");

export async function getRefLibrary(): Promise<RefLibraryData | null> {
  try {
    const raw = JSON.parse(await fs.readFile(file(), "utf8")) as Partial<RefLibraryData>;
    const items = cleanLibrary(raw.items) ?? [];
    return { items, pick: cleanPick(raw.pick, items), updatedAt: Number(raw.updatedAt) || 0 };
  } catch {
    return null;
  }
}

/** Speichern; null = ungültige Daten (nichts geschrieben) */
export async function saveRefLibrary(itemsIn: unknown, pickIn: unknown): Promise<RefLibraryData | null> {
  const items = cleanLibrary(itemsIn);
  if (!items) return null;
  const data: RefLibraryData = { items, pick: cleanPick(pickIn, items), updatedAt: Date.now() };
  await fs.mkdir(path.dirname(file()), { recursive: true });
  const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file());
  return data;
}
