// „Schnitt“: Clips aus der Galerie in eine Reihenfolge legen (nach Clip-Nummer oder von Hand),
// vorne/hinten kürzen und exportieren – als einzelne Clips zum Weiterschneiden oder zu EINEM Video
// zusammengesetzt (ffmpeg auf dem Server bzw. Pod). Mit „In HD“ dasselbe aus den HD-Fassungen der
// Clips (lib/hd.ts). Hier nur reine Logik – getestet in tests/cut.test.ts.

import { HD_FOLDER, isHdFolder } from "./hd";

export const CUT_FOLDER = "schnitt";
/** HD-Schnitte liegen unter „hd/…“, damit sie in der Galerie nur im Bereich HD erscheinen */
export const CUT_HD_FOLDER = `${HD_FOLDER}/${CUT_FOLDER}`;
/** Ordner der fertigen Schnitte („schnitt“ bzw. „hd/schnitt“) */
export const isCutFolder = (subfolder: string) => [CUT_FOLDER, CUT_HD_FOLDER].some((f) => subfolder === f || subfolder.startsWith(f + "/"));
export const CUT_MAX_CLIPS = 400;
export const CUT_MAX_EXPORTS = 12;

export interface CutClip {
  /** eindeutig im Schnitt (derselbe Clip darf mehrfach vorkommen) */
  key: string;
  promptId: string;
  filename: string;
  subfolder: string;
  label: string;
  /** Sekunden ab Clip-Anfang */
  start: number;
  /** Sekunden ab Clip-Anfang, null = bis zum Ende */
  end: number | null;
  /** Länge der Datei in Sekunden, sobald bekannt (Browser oder ffprobe) */
  duration?: number | null;
}

export interface CutExport {
  filename: string;
  subfolder: string;
  /** Kennung in Galerie und /api/view (wie eine prompt_id) */
  promptId: string;
  hd: boolean;
  createdAt: number;
  seconds: number;
  bytes: number;
  clips: number;
  width: number;
  height: number;
  /** "copy" = ohne Neu-Kodieren aneinandergehängt */
  mode: "copy" | "encode";
  /**
   * Export als einzelne Clips (zum Weiterschneiden, z. B. in CapCut): die Dateien in der Reihenfolge
   * des Schnitts. Sie liegen NICHT in der Galerie (dort wären sie nur Doppelte der Clips), sondern in
   * DATA_DIR/cut-exports/<filename>; `filename` ist hier der Name dieses Ordners, `subfolder` leer.
   */
  parts?: CutPart[];
}

export interface CutPart {
  filename: string;
  seconds: number;
  bytes: number;
}

export interface Cut {
  id: string;
  name: string;
  clips: CutClip[];
  createdAt: number;
  updatedAt: number;
  exports: CutExport[];
  /** „In HD“ gedrückt: sobald alle HD-Fassungen da sind, setzt der Server den HD-Schnitt zusammen (parts: als einzelne Clips) */
  hdWanted?: { at: number; parts?: boolean } | null;
}

const SEGMENT = /^[A-Za-z0-9_\-.]+$/;
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const round = (v: number) => Math.round(v * 1000) / 1000;

export function cleanCutName(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) : "";
  return s || "Schnitt";
}

/** Dateiname aus dem Schnitt-Namen: nur harmlose Zeichen */
export function cutFileBase(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return s || "Schnitt";
}

export function validClipFile(f: { filename?: unknown; subfolder?: unknown }): boolean {
  if (typeof f.filename !== "string" || typeof f.subfolder !== "string") return false;
  if (!SEGMENT.test(f.filename) || f.filename === "." || f.filename === "..") return false;
  return f.subfolder.split("/").filter(Boolean).every((p) => SEGMENT.test(p) && p !== "." && p !== "..");
}

/** Eingabe aus dem Browser säubern (Reihenfolge bleibt). Ungültige Clips fallen heraus. */
export function cleanClips(input: unknown): CutClip[] {
  if (!Array.isArray(input)) return [];
  const out: CutClip[] = [];
  const keys = new Set<string>();
  for (const raw of input.slice(0, CUT_MAX_CLIPS)) {
    const c = raw as Partial<CutClip>;
    if (!c || !validClipFile(c) || typeof c.promptId !== "string") continue;
    let key = typeof c.key === "string" && /^[\w-]{1,40}$/.test(c.key) ? c.key : "";
    while (!key || keys.has(key)) key = `c${out.length}_${Math.random().toString(36).slice(2, 8)}`;
    keys.add(key);
    const duration = typeof c.duration === "number" && c.duration > 0 && Number.isFinite(c.duration) ? round(c.duration) : null;
    const trim = cleanTrim(num(c.start, 0), c.end === null || c.end === undefined ? null : num(c.end, NaN), duration);
    out.push({
      key,
      promptId: c.promptId.slice(0, 80),
      filename: c.filename!,
      subfolder: c.subfolder!.replace(/^\/+|\/+$/g, ""),
      label: (typeof c.label === "string" ? c.label : c.filename!).slice(0, 120),
      ...trim,
      duration,
    });
  }
  return out;
}

/** Kürzen auf sinnvolle Werte bringen: 0 ≤ start < end ≤ Länge; „bis zum Ende“ = null */
export function cleanTrim(start: number, end: number | null, duration: number | null | undefined): { start: number; end: number | null } {
  let s = Math.max(0, Number.isFinite(start) ? start : 0);
  let e = end !== null && Number.isFinite(end) && end > 0 ? end : null;
  if (duration && duration > 0) {
    if (e !== null && e >= duration - 0.02) e = null;
    if (s >= duration - 0.05) s = 0;
  }
  if (e !== null && e <= s + 0.05) e = null;
  return { start: round(s), end: e === null ? null : round(e) };
}

/** Wie lange der Clip im Schnitt läuft (null = Länge noch unbekannt) */
export function clipSeconds(c: Pick<CutClip, "start" | "end" | "duration">): number | null {
  const end = c.end ?? c.duration ?? null;
  return end === null ? null : Math.max(0, round(end - c.start));
}

export function cutSeconds(clips: Pick<CutClip, "start" | "end" | "duration">[]): { seconds: number; unknown: number } {
  let seconds = 0;
  let unknown = 0;
  for (const c of clips) {
    const s = clipSeconds(c);
    if (s === null) unknown++;
    else seconds += s;
  }
  return { seconds: round(seconds), unknown };
}

export const isTrimmed = (c: Pick<CutClip, "start" | "end">) => c.start > 0.001 || c.end !== null;

// --- ffmpeg ----------------------------------------------------------------------------

/** Was ffprobe über eine Datei sagt */
export interface MediaInfo {
  width: number;
  height: number;
  /** Bildrate als Bruch, z. B. "48/1" */
  fps: string;
  vcodec: string;
  pixFmt: string;
  profile: string;
  duration: number;
  audio: { codec: string; rate: number; channels: number } | null;
}

/** ffprobe -of json -show_streams -show_format → MediaInfo (null = kein Video) */
export function parseProbe(json: unknown): MediaInfo | null {
  const j = json as { streams?: Record<string, unknown>[]; format?: { duration?: string } };
  const v = j?.streams?.find((s) => s.codec_type === "video");
  if (!v) return null;
  const a = j.streams!.find((s) => s.codec_type === "audio");
  const fps = String(v.avg_frame_rate && v.avg_frame_rate !== "0/0" ? v.avg_frame_rate : (v.r_frame_rate ?? "24/1"));
  const duration = Number(j.format?.duration ?? v.duration ?? 0);
  return {
    width: Number(v.width) || 0,
    height: Number(v.height) || 0,
    fps: /^\d+\/\d+$/.test(fps) && !fps.endsWith("/0") ? fps : "24/1",
    vcodec: String(v.codec_name ?? ""),
    pixFmt: String(v.pix_fmt ?? ""),
    profile: String(v.profile ?? ""),
    duration: Number.isFinite(duration) ? duration : 0,
    audio: a ? { codec: String(a.codec_name ?? ""), rate: Number(a.sample_rate) || 0, channels: Number(a.channels) || 0 } : null,
  };
}

export const fpsNumber = (fps: string) => {
  const [a, b] = fps.split("/").map(Number);
  return b ? a / b : a || 24;
};

export interface Segment {
  /** absolute Datei */
  src: string;
  start: number;
  /** Laufzeit im Schnitt */
  seconds: number;
  trimmed: boolean;
  info: MediaInfo;
}

/** Clip + Datei-Infos → Abschnitt mit echten Sekunden (Kürzen an der wirklichen Länge begrenzt) */
export function toSegment(clip: Pick<CutClip, "start" | "end">, src: string, info: MediaInfo): Segment {
  const t = cleanTrim(clip.start, clip.end, info.duration);
  const end = t.end ?? info.duration;
  return { src, start: t.start, seconds: Math.max(0.04, round(end - t.start)), trimmed: isTrimmed(t), info };
}

const sameVideo = (a: MediaInfo, b: MediaInfo) => a.vcodec === b.vcodec && a.width === b.width && a.height === b.height && a.fps === b.fps && a.pixFmt === b.pixFmt && a.profile === b.profile;
const sameAudio = (a: MediaInfo["audio"], b: MediaInfo["audio"]) => (!a && !b) || (!!a && !!b && a.codec === b.codec && a.rate === b.rate && a.channels === b.channels);

/**
 * Lassen sich die Clips ohne Neu-Kodieren aneinanderhängen? Nur, wenn keiner gekürzt ist und alle
 * dasselbe Format haben (gleicher Codec, Größe, Bildrate, Ton) – der Normalfall bei Clips aus einem Durchgang.
 */
export function canCopy(segs: Segment[]): boolean {
  if (!segs.length) return false;
  const first = segs[0].info;
  if (first.vcodec !== "h264" && first.vcodec !== "hevc") return false;
  return segs.every((s) => !s.trimmed && sameVideo(s.info, first) && sameAudio(s.info.audio, first.audio));
}

export interface Target {
  width: number;
  height: number;
  fps: string;
}

/**
 * Zielformat beim Neu-Kodieren: das des ersten Clips (gerade Kanten – H.264 braucht das).
 * pick = Index des Clips, der stattdessen das Format vorgibt (HD-Schnitt: die erste HD-Fassung).
 */
export function targetOf(segs: Segment[], pick = 0): Target {
  const i = (segs[pick] ?? segs[0]).info;
  const even = (n: number) => Math.max(2, n - (n % 2));
  return { width: even(i.width), height: even(i.height), fps: i.fps };
}

/** Zeile der ffmpeg-concat-Liste (einfache Anführungszeichen maskiert) */
export const concatLine = (abs: string) => `file '${abs.replace(/'/g, "'\\''")}'`;

/** Alle Dateien aneinanderhängen, ohne neu zu kodieren */
export function concatArgs(listFile: string, out: string): string[] {
  return ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile, "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", out];
}

/**
 * Einen Abschnitt ins Zielformat bringen (kürzen, Größe mit Rand anpassen, Bildrate, Ton 48 kHz Stereo –
 * Clips ohne Ton bekommen Stille). Alle Abschnitte entstehen mit denselben Einstellungen und lassen
 * sich danach verlustfrei aneinanderhängen.
 */
export function segmentArgs(seg: Segment, target: Target, out: string): string[] {
  const dur = seg.seconds.toFixed(3);
  const args = ["-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"];
  if (seg.start > 0.001) args.push("-ss", seg.start.toFixed(3));
  args.push("-t", dur, "-i", seg.src);
  if (!seg.info.audio) args.push("-f", "lavfi", "-t", dur, "-i", "anullsrc=r=48000:cl=stereo");
  const { width: w, height: h, fps } = target;
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p`;
  args.push("-map", "0:v:0", "-map", seg.info.audio ? "0:a:0" : "1:a:0", "-vf", vf);
  // apad + -t: Ton genau so lang wie das Bild, sonst läuft er über viele Abschnitte auseinander
  args.push("-af", "aresample=48000,apad", "-ac", "2", "-t", dur);
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-video_track_timescale", "90000");
  args.push("-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", out);
  return args;
}

/** Schlüssel für den Zwischenspeicher eines Abschnitts (Datei-Stand + Schnitt + Zielformat) */
export function segmentCacheKey(seg: Segment, target: Target, fileStamp: string): string {
  return [seg.src, fileStamp, seg.start.toFixed(3), seg.seconds.toFixed(3), target.width, target.height, target.fps, "v1"].join("|");
}

/** „out_time_us=1234567“ aus ffmpeg -progress → Sekunden (null = Zeile ohne Zeit) */
export function progressSeconds(line: string): number | null {
  const m = line.match(/^out_time_(?:us|ms)=(\d+)/);
  return m ? Number(m[1]) / 1e6 : null;
}

// --- HD ------------------------------------------------------------------------------

export type HdState =
  /** der Clip ist schon eine HD-Fassung bzw. es gibt eine */
  | { state: "ready"; filename: string; subfolder: string; promptId: string }
  /** HD-Fassung fehlt noch (lässt sich mit „In HD neu erstellen“ machen) */
  | { state: "missing" }
  /** HD-Fassung ist eingereiht bzw. wird gerade gerechnet */
  | { state: "pending" }
  /** geht nicht in HD (kein H3-Clip, schon groß genug …) – der Clip wird im HD-Schnitt nur vergrößert */
  | { state: "original"; reason: string };

export interface HdFile {
  filename: string;
  subfolder: string;
  promptId: string;
  /** prompt_id des Original-Clips */
  of: string;
  timestamp: number;
}

/**
 * Je Clip: welche Datei kommt in den HD-Schnitt? skip = Grund aus hdPlan, warum der Clip keine
 * HD-Fassung bekommen kann (dann bleibt das Original). Von mehreren HD-Fassungen zählt die neueste.
 */
export function hdStates(
  clips: Pick<CutClip, "promptId" | "filename" | "subfolder">[],
  hdFiles: HdFile[],
  skip: Record<string, string | undefined>,
  pending: Set<string> = new Set(),
): HdState[] {
  const newest = new Map<string, HdFile>();
  for (const f of hdFiles) {
    const cur = newest.get(f.of);
    if (!cur || f.timestamp > cur.timestamp) newest.set(f.of, f);
  }
  return clips.map((c) => {
    if (isHdFolder(c.subfolder)) return { state: "ready", filename: c.filename, subfolder: c.subfolder, promptId: c.promptId };
    const hd = newest.get(c.promptId);
    if (hd) return { state: "ready", filename: hd.filename, subfolder: hd.subfolder, promptId: hd.promptId };
    if (pending.has(c.promptId)) return { state: "pending" };
    const reason = skip[c.promptId];
    return reason ? { state: "original", reason } : { state: "missing" };
  });
}

// --- Reihenfolge nach Clip-Nummer ----------------------------------------------------

/**
 * „Clip_3_00002.mp4“ → Name „Clip_3“, Durchgang 2. Der Video-Node hängt an jeden Clip-Namen einen
 * fünfstelligen Zähler; ohne ihn (fremde Dateien) ist der ganze Name der Clip-Name.
 */
export function clipNameOf(filename: string): { name: string; take: number } {
  const base = filename.replace(/\.[A-Za-z0-9]+$/, "");
  // „__ab12cd34“ hängt der Server an, wenn ein neuer Pod denselben Dateinamen noch einmal liefert
  const m = base.match(/^(.*?)_(\d{5,})_?(?:__\w{1,8}(?:_\d+)?)?$/);
  return m && m[1] ? { name: m[1], take: Number(m[2]) } : { name: base, take: 0 };
}

const natural = new Intl.Collator("de", { numeric: true, sensitivity: "base" });

/**
 * Sortierung fürs Hinzufügen: erst alle „Clip 1“, dann alle „Clip 2“ … (Zahlen als Zahlen, also
 * Clip 2 vor Clip 10). Innerhalb eines Clips: nach Ordner (= Datum), Durchgang 00001 vor 00002, Alter
 * und der Stelle im Clip (geteilte Stücke bleiben in ihrer Reihenfolge).
 */
export function compareClips(
  a: { filename: string; subfolder?: string; timestamp?: number; start?: number },
  b: { filename: string; subfolder?: string; timestamp?: number; start?: number },
): number {
  const x = clipNameOf(a.filename);
  const y = clipNameOf(b.filename);
  return (
    natural.compare(x.name, y.name) ||
    natural.compare(a.subfolder ?? "", b.subfolder ?? "") ||
    x.take - y.take ||
    (a.timestamp ?? 0) - (b.timestamp ?? 0) ||
    (a.start ?? 0) - (b.start ?? 0)
  );
}

/** Stabil sortiert – gleiche Clips behalten ihre bisherige Reihenfolge */
export function sortClips<T extends { filename: string; subfolder?: string; timestamp?: number; start?: number }>(list: T[]): T[] {
  return list
    .map((item, i) => ({ item, i }))
    .sort((a, b) => compareClips(a.item, b.item) || a.i - b.i)
    .map((x) => x.item);
}

/**
 * Neue Clips an ihre Stelle im Schnitt einsortieren (nicht hinten anhängen):
 * - Gibt es den Clip-Namen schon („Clip 3“), kommt der neue zu dieser Gruppe – dort nach Durchgang
 *   einsortiert. Das gilt auch, wenn die Gruppe von Hand woandershin geschoben wurde.
 * - Sonst vor den ersten Clip, der nach ihm käme (Clip 2 vor Clip 3), sonst ans Ende.
 * Die Reihenfolge der vorhandenen Clips bleibt, wie sie ist.
 */
export function insertClips<T extends { filename: string; subfolder?: string; timestamp?: number; start?: number }>(existing: T[], added: T[]): T[] {
  const out = [...existing];
  const sameName = (a: T, b: T) => natural.compare(clipNameOf(a.filename).name, clipNameOf(b.filename).name) === 0;
  for (const clip of sortClips(added)) {
    const group = out.map((c, i) => (sameName(c, clip) ? i : -1)).filter((i) => i >= 0);
    let at: number;
    if (group.length) {
      const later = group.find((i) => compareClips(out[i], clip) > 0);
      at = later ?? group[group.length - 1] + 1;
    } else {
      const later = out.findIndex((c) => compareClips(c, clip) > 0);
      at = later >= 0 ? later : out.length;
    }
    out.splice(at, 0, clip);
  }
  return out;
}

/** Dateiname eines einzeln exportierten Clips: „03_Clip_3_00002.mp4“ – die Nummer hält die Reihenfolge des Schnitts */
export function partFileName(index: number, count: number, source: string, ext?: string): string {
  const width = Math.max(2, String(count).length);
  const m = source.match(/^(.*?)(\.[A-Za-z0-9]+)?$/)!;
  const base = (m[1] || "clip").replace(/[^A-Za-z0-9_\-.]+/g, "_").slice(0, 80);
  return `${String(index + 1).padStart(width, "0")}_${base}${ext ?? m[2] ?? ".mp4"}`;
}

export const formatClock = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};
