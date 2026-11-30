import { promises as fs } from "node:fs";
import path from "node:path";
import { type WatermarkSettings, WM_FILE, cleanWatermarkSettings, placeWatermark } from "../watermark";
import { config } from "./config";

// Wasserzeichen beim Herunterladen: Einstellungen in DATA_DIR/watermark.json, Logo in DATA_DIR/watermark/.
// Gerechnet wird in voller Auflösung; PNG bleibt PNG (verlustfrei).

export class WatermarkError extends Error {}

const SETTINGS = () => config.dataPath("watermark.json");
const DIR = () => config.dataPath("watermark");
const MAX_BYTES = 20 * 1024 * 1024;

export async function getWatermark(): Promise<WatermarkSettings> {
  try {
    return cleanWatermarkSettings(JSON.parse(await fs.readFile(SETTINGS(), "utf8")));
  } catch {
    return cleanWatermarkSettings(null);
  }
}

/** Teil-Änderungen werden mit dem aktuellen Stand zusammengeführt */
export async function saveWatermark(patch: unknown): Promise<WatermarkSettings> {
  const next = cleanWatermarkSettings({ ...(await getWatermark()), ...((patch && typeof patch === "object" ? patch : {}) as object) });
  await fs.mkdir(path.dirname(SETTINGS()), { recursive: true });
  const tmp = `${SETTINGS()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 1));
  await fs.rename(tmp, SETTINGS());
  return next;
}

export function watermarkFilePath(file: string | null): string | null {
  return file && WM_FILE.test(file) ? path.join(DIR(), file) : null;
}

export async function watermarkReady(): Promise<boolean> {
  const s = await getWatermark();
  const abs = watermarkFilePath(s.file);
  return !!(s.enabled && abs && (await fs.stat(abs).then((st) => st.isFile(), () => false)));
}

/** Logo speichern (nur PNG/JPG/WebP, max. 20 MB); ersetzt das bisherige. Liefert den Dateinamen. */
export async function saveWatermarkFile(originalName: string, data: Buffer): Promise<string> {
  if (data.length > MAX_BYTES) throw new WatermarkError("Wasserzeichen-Datei zu groß (max. 20 MB)");
  const sharp = (await import("sharp")).default;
  const meta = await sharp(data)
    .metadata()
    .catch(() => null);
  const ext = meta?.format === "png" ? "png" : meta?.format === "jpeg" ? "jpg" : meta?.format === "webp" ? "webp" : null;
  if (!ext || !meta?.width || !meta?.height) throw new WatermarkError("Bitte ein PNG-, JPG- oder WebP-Bild als Wasserzeichen wählen");
  const stem =
    (originalName.split(/[\\/]/).pop() ?? "")
      .replace(/\.[^.]*$/, "")
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 50) || "wasserzeichen";
  const name = `${stem}_${Date.now().toString(36)}.${ext}`;
  await fs.mkdir(DIR(), { recursive: true });
  // nur ein Wasserzeichen: alte Dateien weg
  for (const old of await fs.readdir(DIR()).catch(() => [] as string[])) await fs.unlink(path.join(DIR(), old)).catch(() => {});
  await fs.writeFile(path.join(DIR(), name), data);
  return name;
}

/** Bild mit Wasserzeichen in voller Größe. Format bleibt (PNG verlustfrei, JPG q100 4:4:4, WebP lossless). */
export async function applyWatermark(abs: string | Buffer): Promise<{ data: Buffer; ext: string }> {
  const s = await getWatermark();
  const wmAbs = watermarkFilePath(s.file);
  if (!s.enabled || !wmAbs || !(await fs.stat(wmAbs).then((st) => st.isFile(), () => false))) throw new WatermarkError("Kein Wasserzeichen eingerichtet (Einstellungen → Wasserzeichen)");
  const sharp = (await import("sharp")).default;
  const base = sharp(abs, { limitInputPixels: 20_000 * 20_000 });
  const meta = await base.metadata();
  if (!meta.width || !meta.height) throw new WatermarkError("Bild nicht lesbar");
  const unreadable = () => new WatermarkError("Wasserzeichen-Datei nicht lesbar – in den Einstellungen neu hochladen");
  const wmMeta = await sharp(wmAbs)
    .metadata()
    .catch(() => {
      throw unreadable();
    });
  if (!wmMeta.width || !wmMeta.height) throw unreadable();

  const place = placeWatermark({ w: meta.width, h: meta.height }, { w: wmMeta.width, h: wmMeta.height }, s);
  // Logo auf Größe bringen, dann Deckkraft (und ggf. „Alphakanal nicht benutzen“) in den Alphakanal rechnen
  const { data: px, info } = await sharp(wmAbs)
    .resize(place.width, place.height, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw unreadable();
    });
  const k = s.opacity / 100;
  for (let i = 3; i < px.length; i += 4) px[i] = Math.round((s.ignoreAlpha ? 255 : px[i]) * k);
  const logo = await sharp(px, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();

  let composed = base.composite([place.tile ? { input: logo, tile: true, gravity: "northwest" } : { input: logo, left: place.left, top: place.top }]);
  // Original ohne Transparenz → auch das Ergebnis ohne (sonst ~8 % größer, ohne sichtbaren Unterschied)
  if (!meta.hasAlpha) composed = composed.removeAlpha();
  if (meta.format === "jpeg") return { data: await composed.jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer(), ext: "jpg" };
  if (meta.format === "webp") return { data: await composed.webp({ lossless: true }).toBuffer(), ext: "webp" };
  // adaptive Filter wie ComfyUI/Pillow – ohne sie wird die (gleich gute, verlustfreie) Datei bis zu doppelt so groß
  return { data: await composed.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer(), ext: "png" };
}
