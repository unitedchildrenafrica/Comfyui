export type Ref = [string, number];

export interface ApiNode {
  inputs: Record<string, unknown>;
  class_type?: string;
  _meta?: { title: string };
}

export type ApiWorkflow = Record<string, ApiNode>;

export function clone<T>(value: T): T {
  return structuredClone(value);
}

export function isRef(value: unknown): value is Ref {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "number"
  );
}

export function node(wf: ApiWorkflow, id: string): ApiNode {
  const n = wf[id];
  if (!n) throw new Error(`Node ${id} fehlt im Template`);
  return n;
}

export function removeNodes(wf: ApiWorkflow, ids: string[]) {
  for (const id of ids) delete wf[id];
}

/** Liefert eine Liste aller Probleme: tote Referenzen und fehlende class_type. */
export function validateWorkflow(wf: ApiWorkflow): string[] {
  const errors: string[] = [];
  for (const [id, n] of Object.entries(wf)) {
    if (!n.class_type) errors.push(`Node ${id}: class_type fehlt`);
    for (const [key, value] of Object.entries(n.inputs)) {
      if (isRef(value) && !wf[value[0]]) {
        errors.push(`Node ${id}.${key} zeigt auf fehlende Node ${value[0]}`);
      }
    }
  }
  return errors;
}

export function assertValid(wf: ApiWorkflow): ApiWorkflow {
  const errors = validateWorkflow(wf);
  if (errors.length) throw new Error(errors.join("; "));
  return wf;
}

export function roundTo(value: number, multiple: number): number {
  return Math.max(multiple, Math.round(value / multiple) * multiple);
}

/** Hires-Zielgröße. WAI/Pony/Anima runden auf 8, Krea 2 auf 16. */
export function scaledSize(width: number, height: number, factor: number, multiple = 8) {
  return { width: roundTo(width * factor, multiple), height: roundTo(height * factor, multiple) };
}

const SEGMENT = /^[A-Za-z0-9_\-.]+$/;

const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };

/**
 * Ordnernamen so umschreiben, dass er als Ordner taugt: Leerzeichen → "_", Umlaute ausgeschrieben,
 * Apostroph/Anführungszeichen weg, alles andere (Klammern, Komma …) → "_". "Lara's Set (Strand)" →
 * "Laras_Set_Strand". Bleibt nichts übrig, kommt "" zurück. Unterordner mit "/" bleiben erhalten.
 */
export function cleanFolder(folder: string): string {
  return String(folder ?? "")
    .split(/[\\/]+/)
    .map((part) =>
      part
        .replace(/[äöüÄÖÜß]/g, (c) => UMLAUTS[c])
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/['’‘`´"“”„]/g, "")
        .replace(/[^A-Za-z0-9_\-.]+/g, "_")
        .replace(/_+/g, "_")
        .replace(/^[_.]+|[_.]+$/g, "")
        .slice(0, 80),
    )
    .filter(Boolean)
    .join("/");
}

/**
 * Ordner wie "wai" oder "wai/serie1" – keine absoluten Pfade, kein "..". Namen mit Leerzeichen oder
 * Sonderzeichen werden umgeschrieben (cleanFolder) statt verworfen – sonst landete das Set unbemerkt
 * im Standard-Ordner und ließ sich in der Galerie nicht filtern.
 */
export function safeFolder(folder: string, fallback: string): string {
  return cleanFolder(folder) || fallback;
}

/** Ordnername, der ohne Umschreiben als Ordner taugt ("wai", "wai/serie1") */
export function safeFolderName(folder: string): boolean {
  const parts = folder.trim().split("/").filter(Boolean);
  return parts.length > 0 && parts.every((p) => SEGMENT.test(p) && p !== "." && p !== "..");
}

export function isSafeName(name: string): boolean {
  return SEGMENT.test(name) && name !== "." && name !== "..";
}
