// Wasserzeichen beim Herunterladen: Einstellungen (wie im Desktop-Programm des Nutzers) und reine Geometrie.

export type WmAnchor = "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";

export interface WatermarkSettings {
  enabled: boolean;
  /** Dateiname in DATA_DIR/watermark/ */
  file: string | null;
  size: "proportional" | "fit" | "stretch" | "tile";
  /** proportional/gekachelt: längste Seite des Wasserzeichens = percent % der gewählten Bildseite */
  percent: number;
  relativeTo: "longest" | "shortest" | "width" | "height";
  anchor: WmAnchor;
  /** Pixel vom Ankerpunkt nach innen (bei Mitte: verschiebt nach rechts/unten) */
  offsetX: number;
  offsetY: number;
  /** 0–100 */
  opacity: number;
  /** „Alphakanal nicht benutzen“: Wasserzeichen deckend, nur die Deckkraft zählt */
  ignoreAlpha: boolean;
}

export const WM_ANCHORS: { value: WmAnchor; label: string }[] = [
  { value: "top-left", label: "Oben-Links" },
  { value: "top", label: "Oben" },
  { value: "top-right", label: "Oben-Rechts" },
  { value: "left", label: "Links" },
  { value: "center", label: "Mitte" },
  { value: "right", label: "Rechts" },
  { value: "bottom-left", label: "Unten-Links" },
  { value: "bottom", label: "Unten" },
  { value: "bottom-right", label: "Unten-Rechts" },
];

export const DEFAULT_WATERMARK: WatermarkSettings = {
  enabled: true,
  file: null,
  size: "proportional",
  percent: 13,
  relativeTo: "longest",
  anchor: "top-left",
  offsetX: 5,
  offsetY: 5,
  opacity: 75,
  ignoreAlpha: false,
};

export const WM_FILE = /^[A-Za-z0-9_-]{1,80}\.(png|jpe?g|webp)$/i;

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const num = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v * 100) / 100)) : fallback;

export function cleanWatermarkSettings(raw: unknown): WatermarkSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_WATERMARK;
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    file: typeof r.file === "string" && WM_FILE.test(r.file) ? r.file : null,
    size: pick(r.size, ["proportional", "fit", "stretch", "tile"] as const, d.size),
    percent: num(r.percent, 1, 100, d.percent),
    relativeTo: pick(r.relativeTo, ["longest", "shortest", "width", "height"] as const, d.relativeTo),
    anchor: pick(r.anchor, WM_ANCHORS.map((a) => a.value), d.anchor),
    offsetX: num(r.offsetX, -10000, 10000, d.offsetX),
    offsetY: num(r.offsetY, -10000, 10000, d.offsetY),
    opacity: num(r.opacity, 0, 100, d.opacity),
    ignoreAlpha: typeof r.ignoreAlpha === "boolean" ? r.ignoreAlpha : d.ignoreAlpha,
  };
}

/** Wo und wie groß das Wasserzeichen aufs Bild kommt (ganze Pixel, nie größer als das Bild) */
export function placeWatermark(
  img: { w: number; h: number },
  wm: { w: number; h: number },
  s: Pick<WatermarkSettings, "size" | "percent" | "relativeTo" | "anchor" | "offsetX" | "offsetY">,
): { width: number; height: number; left: number; top: number; tile: boolean } {
  if (s.size === "stretch") return { width: img.w, height: img.h, left: 0, top: 0, tile: false };

  let scale: number;
  if (s.size === "fit") scale = Math.min(img.w / wm.w, img.h / wm.h);
  else {
    const ref = { longest: Math.max(img.w, img.h), shortest: Math.min(img.w, img.h), width: img.w, height: img.h }[s.relativeTo];
    scale = ((s.percent / 100) * ref) / Math.max(wm.w, wm.h);
  }
  // nie größer als das Bild
  scale = Math.min(scale, img.w / wm.w, img.h / wm.h);
  const width = Math.max(1, Math.min(img.w, Math.round(wm.w * scale)));
  const height = Math.max(1, Math.min(img.h, Math.round(wm.h * scale)));
  if (s.size === "tile") return { width, height, left: 0, top: 0, tile: true };

  const [v, hz] = s.anchor === "center" ? ["center", "center"] : s.anchor.includes("-") ? s.anchor.split("-") : ["top", "bottom"].includes(s.anchor) ? [s.anchor, "center"] : ["center", s.anchor];
  const left = hz === "left" ? s.offsetX : hz === "right" ? img.w - width - s.offsetX : Math.round((img.w - width) / 2) + s.offsetX;
  const top = v === "top" ? s.offsetY : v === "bottom" ? img.h - height - s.offsetY : Math.round((img.h - height) / 2) + s.offsetY;
  const clamp = (x: number, max: number) => Math.min(Math.max(0, Math.round(x)), Math.max(0, max));
  return { width, height, left: clamp(left, img.w - width), top: clamp(top, img.h - height), tile: false };
}
