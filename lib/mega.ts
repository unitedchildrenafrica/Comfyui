// Mega-Upload aus dem Check-Tab: Typen und reine Hilfsfunktionen (Client + Server).

export interface MegaFolder {
  id: string;
  name: string;
}

export type MegaUploadStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface MegaUpload {
  id: string;
  /** Ordnername bei Mega */
  name: string;
  /** Zielordner bei Mega (null = oberste Ebene der Cloud) */
  targetId: string | null;
  /** Pfad des Zielordners zur Anzeige, z. B. „Cloud / Customs“ */
  targetPath: string;
  total: number;
  /** neu hochgeladen */
  done: number;
  /** lag schon im Mega-Ordner */
  skipped: number;
  bytes: number;
  bytesDone: number;
  status: MegaUploadStatus;
  error?: string;
  /** Dateien, die nicht hochgeladen werden konnten („name: Grund“) */
  failed: string[];
  /** Freigabe-Link des Ordners – erst, wenn alles oben ist */
  link?: string;
  /** Bilder mit Wasserzeichen */
  wm: boolean;
  createdAt: number;
  finishedAt?: number;
}

export const MEGA_HISTORY_MAX = 50;

/** Ordnername bei Mega: ohne Schrägstriche und Steuerzeichen, höchstens 120 Zeichen. null = leer/ungültig */
export function cleanMegaName(raw: unknown): string | null {
  const name = String(raw ?? "")
    .replace(/[\\/\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .trim();
  return name && name !== "." && name !== ".." ? name : null;
}

export const megaActive = (u: { status: MegaUploadStatus }) => u.status === "queued" || u.status === "running";
