// Tab „Check“: fertige Sets aus der Galerie aussortieren (Client + Server, reine Funktionen).

export interface CheckSet {
  name: string;
  /** Dateien im Set (ohne Papierkorb) */
  count: number;
  bytes: number;
  /** davon schon mit ✓ behalten */
  kept: number;
  /** mit ✗ aussortiert, noch im Papierkorb (Rückgängig möglich) */
  trash: number;
  cover: string | null;
  updatedAt: number;
  /** Für wen das Set ist („“ = nicht eingetragen) */
  customer: string;
  /** Von Hand nach „Own“ gelegt: darum kümmert sich der Besitzer selbst */
  own?: boolean;
  /** Titel, nach dem die Dateien benannt wurden („Rapunzel“ → Rapunzel 1, Rapunzel 2 …), „“ = noch keiner */
  title?: string;
  /** Alle Dateien heißen schon nach dem Titel */
  named?: boolean;
  /** Patreon-Chat dieses Kunden, falls er unter den Mitgliedern gefunden wurde */
  chatUrl?: string | null;
  /** Kunde eingetragen, aber bei Patreon nicht (eindeutig) gefunden */
  chatMissing?: boolean;
}

export interface CheckItem {
  name: string;
  kind: "image" | "video";
  size: number;
  kept: boolean;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv)$/i;

export function checkKind(name: string): "image" | "video" | null {
  if (IMAGE_EXT.test(name)) return "image";
  if (VIDEO_EXT.test(name)) return "video";
  return null;
}

/**
 * Die drei Ordner im Check-Tab: Sets mit Kunde sind Customs, alle anderen General – außer denen,
 * die von Hand nach Own gelegt wurden (darum kümmert sich der Besitzer selbst).
 */
export type CheckFolder = "customs" | "general" | "own";
export const CHECK_FOLDERS: readonly { id: CheckFolder; label: string }[] = [
  { id: "customs", label: "Customs" },
  { id: "general", label: "General" },
  { id: "own", label: "Own" },
];
export const checkFolder = (set: { customer: string; own?: boolean }): CheckFolder => (set.own ? "own" : set.customer.trim() ? "customs" : "general");

/** Set-Name: Buchstaben, Ziffern, - _ . (wie Galerie-Ordner), nicht mit Punkt beginnend, höchstens 80 Zeichen */
export function cleanSetName(raw: string): string | null {
  const name = String(raw ?? "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    // Galerie-Ordner „wai/2026-12-09“ → „wai_2026-12-09“
    .replace(/[\/\s]+/g, "_")
    .replace(/[^A-Za-z0-9_\-.]/g, "")
    .replace(/^\.+/, "")
    .slice(0, 80);
  return name || null;
}

/** Kundenname am Set: wie eingegeben, nur aufgeräumt (eine Zeile, höchstens 80 Zeichen) */
export function cleanCustomer(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
}

/**
 * Titel, nach dem die Dateien eines Sets benannt werden: wie eingegeben, nur ohne Zeichen, die in
 * Dateinamen stören (Pfadtrenner, Anführungszeichen …), und nicht mit - oder . am Anfang. Höchstens 60 Zeichen.
 */
export function cleanFileTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[^\p{L}\p{N} _\-.()&+,!]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^[-.\s]+/, "")
    .slice(0, 60)
    .replace(/[.\s]+$/, "");
}

/** „Rapunzel“, 3, „.png“ → „Rapunzel 3.png“ */
export const titledName = (title: string, n: number, ext: string) => `${title} ${n}${ext}`;

/** Heißen alle Dateien schon „<Titel> <Zahl>.<Endung>“? */
export function filesNamed(title: string, names: string[]): boolean {
  if (!title || !names.length) return false;
  return names.every((n) => {
    const dot = n.lastIndexOf(".");
    const base = dot > 0 ? n.slice(0, dot) : n;
    return base.startsWith(`${title} `) && /^\d+$/.test(base.slice(title.length + 1));
  });
}

/** Freier Dateiname im Set: „a.png“ → „a_2.png“, wenn „a.png“ schon vergeben ist */
export function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Index des nächsten noch nicht entschiedenen Bildes ab `from` (mit Umlauf), -1 = alles geprüft */
export function nextOpen(items: { kept: boolean }[], from = 0): number {
  const n = items.length;
  for (let i = 0; i < n; i++) {
    const idx = (from + i) % n;
    if (!items[idx].kept) return idx;
  }
  return -1;
}
