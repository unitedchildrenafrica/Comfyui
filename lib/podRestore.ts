// „Ordner vom Pod zurückholen“: reine Hilfsfunktionen und Typen (Client + Server).
//
// Löschen in der Galerie entfernt nur die Kopie auf dem Server – auf dem Pod, der die Dateien erzeugt
// hat, liegen sie weiter (solange es ihn gibt). Hier werden sie von dort wieder geholt.

export interface PodFolderInfo {
  folder: string;
  /** Dateien / Bytes auf dem Pod (samt Unterordnern) */
  files: number;
  bytes: number;
  /** Dateien, die davon auf dem Server liegen */
  here: number;
}

export interface PodFolders {
  id: string;
  gpu?: string;
  folders: PodFolderInfo[];
  error?: string;
}

export interface PodRestoreJob {
  pod: string;
  folder: string;
  running: boolean;
  total: number;
  /** vom Pod geholt */
  fetched: number;
  /** lag schon auf dem Server */
  present: number;
  failed: { file: string; error: string }[];
  failedCount: number;
  bytes: number;
  bytesDone: number;
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

const VIDEO = /\.(mp4|webm|mov|mkv)$/i;
export const podFileKind = (filename: string): "image" | "video" => (VIDEO.test(filename) ? "video" : "image");

/** „bild_001_00001_.png“ → „bild_001“, „clip_00003.mp4“ → „clip“ (der Name, den der Job vergeben hat) */
export function outputBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").replace(/_\d{3,}_?$/, "");
}

export interface JobHint {
  promptId: string;
  folder: string;
  label: string;
  createdAt: number;
}

/**
 * Zu welchem Job gehört eine Datei, die nicht mehr im ComfyUI-Verlauf steht? Gleicher Ordner, gleicher
 * Name; bei mehreren (Einzelbilder heißen alle gleich) der letzte, der vor der Datei abgeschickt wurde.
 */
export function matchJob(f: { subfolder: string; filename: string; mtime: number }, byLabel: Map<string, JobHint[]>): JobHint | null {
  const list = (byLabel.get(outputBaseName(f.filename)) ?? []).filter((j) => f.subfolder === j.folder || f.subfolder.startsWith(`${j.folder}/`));
  if (!list.length) return null;
  // 60 s Spielraum: Uhren von Server und Pod gehen nicht auf die Sekunde gleich
  const before = list.filter((j) => j.createdAt <= f.mtime + 60_000);
  return (before.length ? before : list).reduce((a, b) => (before.length ? (b.createdAt > a.createdAt ? b : a) : b.createdAt < a.createdAt ? b : a));
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1).replace(".", ",")} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
