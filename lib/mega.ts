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
  /** Für wen das Set ist (aus dem Check-Tab) – damit beim Link klar ist, an wen er geht */
  customer?: string;
  /** Set im Check-Tab, aus dem hochgeladen wurde – wird der Kunde dort korrigiert, gilt das auch hier */
  set?: string;
  /** Patreon-Chat des Kunden bzw. „nicht gefunden“ – nur in der Anzeige, wird nicht gespeichert */
  chatUrl?: string | null;
  chatMissing?: boolean;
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

/** Vorschläge für die Nachricht an den Kunden – im Check-Tab änderbar (DATA_DIR/mega-messages.json) */
export const MEGA_MESSAGES_DEFAULT: readonly string[] = [
  "Hiii, your set is ready :)\nEnjoy!\nAs always: if anything's missing or something's not right, just message me 🫶",
  "Hey hey, your custom set is finished ✨\nHope you love it!\nIf anything's missing or you'd like something changed, just let me know 🫶",
  "Hiii, here's your set – all done :)\nHave fun with it!\nAnd as always: if something's off or missing, just send me a message 💜",
];
export const MEGA_MESSAGE_MAX = 1000;

/** Immer genau so viele Texte wie Vorschläge; Leeres oder Ungültiges wird wieder zum Vorschlag */
export function normalizeMegaMessages(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  return MEGA_MESSAGES_DEFAULT.map((fallback, i) => {
    const text = typeof list[i] === "string" ? (list[i] as string).replace(/\r\n?/g, "\n").trim().slice(0, MEGA_MESSAGE_MAX).trim() : "";
    return text || fallback;
  });
}

/** Was kopiert wird: der Text, eine Leerzeile, der Link */
export function megaMessage(text: string, link: string): string {
  const t = text.trim();
  return t ? `${t}\n\n${link}` : link;
}
