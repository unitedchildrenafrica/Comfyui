// Ref-Bibliothek für MiniMax H3: alle Referenzen einmal hochladen, jede bekommt einen Namen und
// (optional) einen Ordner. Pro Prompt werden daraus höchstens 9 Bilder (+ 3 Videos, 3 Tonspuren)
// genommen – entweder die angetippte Auswahl oder die Namen, die im Prompt stehen:
//   Zeile „Refs: Mia Uniform, Strand Abend“ über dem Clip → genau diese, in dieser Reihenfolge
//   „<Mia Uniform>“ im Prompt-Text → kommt automatisch dazu und wird zu „<Picture n>“
// Die Ref-Tabs bleiben daneben bestehen; ein Schalter im Formular wählt, was ohne Kopfzeile gilt.

import { buildH3Prompt, plainLine } from "./h3prompt";
import { refTag } from "./h3refs";
import type { H3Blocks, H3Ref, H3Settings, LibRef } from "./types";
import { H3_BLOCK_KEYS } from "./types";

export const LIB_MAX_ITEMS = 1000;
export const LIB_NAME_MAX = 40;
/** Länge eines Ordnernamens (ein Abschnitt des Pfads) */
export const LIB_FOLDER_MAX = 40;
/** Unterordner-Tiefe („A/B/C/D/E/F“) */
export const LIB_FOLDER_DEPTH = 6;
/** Ordner, die immer als Vorschlag erscheinen */
export const LIB_FOLDER_DEFAULTS = ["Charaktere", "Settings"];

/** Vergleichsform eines Namens: Groß/klein, Leerzeichen, „_“ und „-“ egal */
export const normName = (s: string) => s.toLowerCase().replace(/[\s_\-]+/g, " ").trim();

/** Tags, die H3 selbst kennt – so darf keine Referenz heißen */
const RESERVED = /^(?:picture|video|audio|subject|shot)\s*\d*$|^(?:d|s\d*)$/i;

/** Name säubern: keine spitzen Klammern, Kommas, Strichpunkte, Zeilenumbrüche (trennen die Refs-Zeile) */
export function cleanLibName(input: unknown): string {
  if (typeof input !== "string") return "";
  return input.replace(/[<>,;|"\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, LIB_NAME_MAX).trim();
}

export const LIB_DESC_MAX = 160;
/** Beschreibung für Claude: eine Zeile, gekürzt */
export const cleanLibDesc = (input: unknown) => (typeof input === "string" ? input.replace(/\s+/g, " ").trim().slice(0, LIB_DESC_MAX).trim() : "");

/**
 * Ordner-Pfad säubern: Abschnitte durch „/“ getrennt („Love Island/Charakter/Elsa“), jeder
 * ohne Sonderzeichen; „.“, „..“ und leere Abschnitte fallen weg.
 */
export function cleanLibFolder(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .split(/[\\/]+/)
    .map((part) => part.replace(/[<>:\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, LIB_FOLDER_MAX).trim())
    .filter((part) => part && part !== "." && part !== "..")
    .slice(0, LIB_FOLDER_DEPTH)
    .join("/");
}

export const folderParts = (folder: string) => (folder ? folder.split("/") : []);
/** Anzeige eines Pfads: „Love Island › Charakter › Elsa“ */
export const folderLabel = (folder: string) => folderParts(folder).join(" › ");
export const parentFolder = (folder: string) => folderParts(folder).slice(0, -1).join("/");
/** Liegt der Ordner `folder` in `path` (oder ist er es)? "" = alles */
export const inFolder = (folder: string, path: string) => !path || folder === path || folder.startsWith(`${path}/`);

/** Direkte Unterordner von `path` (volle Pfade), sortiert */
export function childFolders(folders: string[], path: string): string[] {
  const depth = folderParts(path).length;
  const out = new Set<string>();
  for (const f of folders) {
    if (!f || f === path || !inFolder(f, path)) continue;
    out.add(folderParts(f).slice(0, depth + 1).join("/"));
  }
  return [...out].sort((a, b) => a.localeCompare(b, "de", { numeric: true, sensitivity: "base" }));
}

/** Ordner umbenennen/verschieben: alle Einträge darin (auch in Unterordnern) ziehen mit */
export function moveFolder<T extends { folder: string }>(items: T[], from: string, to: string): T[] {
  const target = cleanLibFolder(to);
  if (!from || target === from) return items;
  return items.map((it) => (inFolder(it.folder, from) ? { ...it, folder: cleanLibFolder(target + it.folder.slice(from.length)) } : it));
}

/** Darf eine Referenz so heißen? Fehlertext oder null */
export function libNameError(name: string, others: { name: string }[]): string | null {
  if (!name) return "Bitte einen Namen eingeben";
  if (RESERVED.test(normName(name))) return `„${name}“ ist ein H3-Tag – bitte anders nennen`;
  if (others.some((o) => normName(o.name) === normName(name))) return `„${name}“ gibt es schon`;
  return null;
}

/** Freien Namen finden: „Mia“ → „Mia 2“, „Mia 3“ … */
export function uniqueLibName(wanted: string, others: { name: string }[]): string {
  let base = cleanLibName(wanted) || "Ref";
  if (RESERVED.test(normName(base))) base = `${base} Ref`.slice(0, LIB_NAME_MAX);
  const taken = new Set(others.map((o) => normName(o.name)));
  if (!taken.has(normName(base))) return base;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const name = base.slice(0, LIB_NAME_MAX - suffix.length).trim() + suffix;
    if (!taken.has(normName(name))) return name;
  }
}

/** Namensvorschlag aus dem Dateinamen: „mia_uniform (1).png“ → „mia uniform“ */
export function nameFromFile(filename: string): string {
  const base = (filename.split(/[\\/]/).pop() ?? filename).replace(/\.[a-z0-9]{1,5}$/i, "");
  return cleanLibName(base.replace(/\s*\(\d+\)$/, "").replace(/[_\-]+/g, " "));
}

/** „Refs: Mia Uniform, Strand“ / „Referenzen: …“ – „Refs: keine“ = ohne Referenzen */
const REFS_LINE = /^(?:refs?|referenzen)\s*[:=]\s*(.+)$/i;

/** Namen aus einer Refs-Zeile (Reihenfolge = <Picture 1>, <Picture 2> …) oder null */
export function parseRefsLine(line: string): string[] | null {
  const m = plainLine(line).match(REFS_LINE);
  if (!m) return null;
  const value = m[1].trim();
  if (/^(?:keine|kein|none|nichts|-+|–)$/i.test(value)) return [];
  const names = value
    .split(/[,;|]/)
    .map((n) => cleanLibName(n.trim().replace(/^<\s*|\s*>$/g, "")))
    .filter(Boolean);
  return names.length ? names : null;
}

/** Nur die Felder, die in den Job gehören */
export function toH3Ref(r: H3Ref): H3Ref {
  const out: H3Ref = { kind: r.kind, filename: r.filename };
  if (r.trimStart !== undefined) out.trimStart = r.trimStart;
  if (r.trimEnd !== undefined) out.trimEnd = r.trimEnd;
  if (r.duration !== undefined) out.duration = r.duration;
  if (r.kind === "video" && r.mediaMode) out.mediaMode = r.mediaMode;
  return out;
}

/** „<…>“ im Prompt, das H3 selbst versteht (kein Bibliotheks-Name) */
const H3_TAG = /^\/?(?:(?:picture|video|audio|subject)\s*\d+|d)$/i;
const ANGLE_TAG = /<\s*([^<>\n]{1,60}?)\s*>/g;

export interface LibResolved {
  /** die Bibliotheks-Einträge in Prompt-Reihenfolge */
  items: LibRef[];
  /** dieselben als Job-Referenzen */
  refs: H3Ref[];
  /** Namen aus der Refs-Zeile, die es nicht gibt (→ Fehler) */
  unknown: string[];
  /** „<…>“ im Text, das weder H3-Tag noch Bibliotheks-Name ist (→ Hinweis) */
  unknownTags: string[];
  /** Namen, die nur über den Prompt-Text dazukamen */
  fromText: string[];
  /** Text mit „<Name>“ → „<Picture n>“ */
  text: string;
  /** einzelne Texte (Blöcke) genauso ersetzen */
  replace: (text: string) => string;
}

/**
 * Welche Referenzen gelten für diesen Prompt?
 *   listed = Namen aus einer Refs-Zeile → genau diese (Reihenfolge wie geschrieben)
 *   sonst  = die angetippte Auswahl (pick)
 * In beiden Fällen kommen Namen, die als „<Name>“ im Text stehen, hinten dazu.
 */
export function resolveLibrary(text: string, library: LibRef[], opts: { pick?: string[]; listed?: string[] | null }): LibResolved {
  const byName = new Map(library.map((it) => [normName(it.name), it]));
  const byId = new Map(library.map((it) => [it.id, it]));
  const items: LibRef[] = [];
  const unknown: string[] = [];
  const add = (it: LibRef) => {
    if (!items.includes(it)) items.push(it);
  };
  if (opts.listed) {
    for (const name of opts.listed) {
      const it = byName.get(normName(name));
      if (it) add(it);
      else if (!unknown.includes(name)) unknown.push(name);
    }
  } else {
    for (const id of opts.pick ?? []) {
      const it = byId.get(id);
      if (it) add(it);
    }
  }
  const unknownTags: string[] = [];
  const fromText: string[] = [];
  for (const m of text.matchAll(ANGLE_TAG)) {
    const inner = m[1].trim();
    if (!inner || H3_TAG.test(inner)) continue;
    const it = byName.get(normName(inner));
    if (!it) {
      if (!unknownTags.includes(`<${inner}>`)) unknownTags.push(`<${inner}>`);
    } else if (!items.includes(it)) {
      items.push(it);
      fromText.push(it.name);
    }
  }
  const refs = items.map(toH3Ref);
  const tagOf = new Map(items.map((it, i) => [normName(it.name), refTag(refs, refs[i])]));
  const replace = (t: string) =>
    t.replace(ANGLE_TAG, (whole, inner: string) => {
      if (H3_TAG.test(inner.trim())) return whole;
      return tagOf.get(normName(inner)) ?? whole;
    });
  return { items, refs, unknown, unknownTags, fromText, text: replace(text), replace };
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** Ähnliche Namen für die Fehlermeldung („Mia Unifrom“ → „Mia Uniform“), der ähnlichste zuerst */
export function similarNames(name: string, library: { name: string }[], max = 3): string[] {
  const n = normName(name);
  const words = n.split(" ").filter((w) => w.length >= 3);
  return library
    .map((it) => {
      const o = normName(it.name);
      const shared = words.some((w) => o.includes(w)) || o.startsWith(n) || n.startsWith(o);
      return { name: it.name, dist: editDistance(n, o), shared };
    })
    .filter((x) => x.shared || x.dist <= Math.max(2, Math.floor(n.length / 4)))
    .sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name, "de"))
    .slice(0, max)
    .map((x) => x.name);
}

/** Meldung für unbekannte Namen aus einer Refs-Zeile */
export function unknownNamesMessage(unknown: string[], library: { name: string }[]): string {
  return unknown
    .map((u) => {
      const near = similarNames(u, library);
      return `„${u}“ gibt es nicht in der Ref-Bibliothek${near.length ? ` (ähnlich: ${near.join(", ")})` : ""}`;
    })
    .join("; ");
}

/**
 * Einzelner Prompt (kein Batch) im Bibliotheks-Modus: Referenzen bestimmen und die Namen in
 * Blöcken bzw. im kompletten Prompt durch die Tags ersetzen.
 */
export function applyLibrary<T extends Pick<H3Settings, "promptInput" | "mode" | "blocks" | "fullPrompt">>(
  s: T,
  library: LibRef[],
  pick: string[],
): { settings: T & { refs: H3Ref[] }; resolved: LibResolved } {
  const useBlocks = s.promptInput === "blocks" && s.mode === "REF2VA";
  const text = useBlocks ? buildH3Prompt(s.blocks) : s.fullPrompt;
  const resolved = resolveLibrary(text, library, { pick });
  const blocks = { ...s.blocks } as H3Blocks;
  for (const key of H3_BLOCK_KEYS) blocks[key] = resolved.replace(s.blocks[key] ?? "");
  return { settings: { ...s, refs: resolved.refs, blocks, fullPrompt: resolved.replace(s.fullPrompt ?? "") }, resolved };
}

/** Ordner der Bibliothek, alphabetisch; "" (ohne Ordner) steht hinten */
export function libFolders(library: { folder: string }[]): string[] {
  const set = new Set(library.map((it) => it.folder));
  return [...set].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "de", { numeric: true })));
}

export const sortByName = <T extends { name: string }>(items: T[]) => [...items].sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true, sensitivity: "base" }));

const EXT_KIND: Record<string, H3Ref["kind"]> = {};
for (const e of ["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif", "heic", "heif", "tif", "tiff"]) EXT_KIND[e] = "image";
for (const e of ["mp4", "mov", "webm", "mkv", "m4v"]) EXT_KIND[e] = "video";
for (const e of ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"]) EXT_KIND[e] = "audio";

/** Bild, Video oder Audio? Nach Dateiendung, sonst nach MIME-Typ; null = keine Referenz-Datei */
export function refKindOfFile(name: string, type = ""): H3Ref["kind"] | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? "";
  if (EXT_KIND[ext]) return EXT_KIND[ext];
  const major = type.split("/")[0];
  return major === "image" || major === "video" || major === "audio" ? major : null;
}

export interface FolderUploadEntry {
  /** Position in der übergebenen Dateiliste */
  index: number;
  kind: H3Ref["kind"];
  folder: string;
  name: string;
  origin: string;
}

export interface FolderUploadPlan {
  entries: FolderUploadEntry[];
  /** schon in der Bibliothek (gleicher Pfad wie bei einem früheren Upload) */
  existing: number;
  /** keine Bilder/Videos/Audios (Textdateien, .DS_Store …) */
  ignored: string[];
  /** passten nicht mehr in die Bibliothek */
  overLimit: number;
  /** neue Ordner-Pfade, sortiert */
  folders: string[];
}

/**
 * Ordner- oder ZIP-Upload planen: Aus „Love Island/Charakter/Elsa/front.png“ wird die Referenz
 * „front“ im Ordner „Love Island › Charakter › Elsa“. `base` = Ordner, in dem man gerade steht.
 * Gibt es einen Dateinamen mehrfach (jede Figur hat ein „front.png“), bekommen alle davon den
 * Ordnernamen davor: „Elsa front“, „Rapunzel front“.
 */
export function planFolderUpload(files: { path: string; type?: string }[], base: string, library: Pick<LibRef, "name" | "origin">[]): FolderUploadPlan {
  const plan: FolderUploadPlan = { entries: [], existing: 0, ignored: [], overLimit: 0, folders: [] };
  const known = new Set(library.map((it) => it.origin).filter(Boolean));
  const names: { name: string }[] = library.map((it) => ({ name: it.name }));
  const folders = new Set<string>();
  const sorted = files
    .map((f, index) => {
      const parts = f.path.split(/[\\/]+/).filter(Boolean);
      const file = parts.pop() ?? "";
      return { ...f, index, parts, file, hidden: !file || file.startsWith(".") || parts.some((p) => p === "__MACOSX" || p.startsWith(".")) };
    })
    .filter((f) => !f.hidden)
    .sort((a, b) => a.path.localeCompare(b.path, "de", { numeric: true, sensitivity: "base" }));
  // wie oft kommt ein Name vor (in diesem Upload und in der Bibliothek)?
  const seen = new Map<string, number>();
  const count = (n: string) => seen.set(normName(n), (seen.get(normName(n)) ?? 0) + 1);
  library.forEach((it) => count(it.name));
  sorted.forEach((f) => refKindOfFile(f.file, f.type) && count(nameFromFile(f.file) || "Ref"));
  for (const f of sorted) {
    const { parts, file } = f;
    const kind = refKindOfFile(file, f.type);
    if (!kind) {
      plan.ignored.push(f.path);
      continue;
    }
    const folder = cleanLibFolder([base, ...parts].join("/"));
    const origin = `${folder}/${file}`.replace(/^\//, "");
    if (known.has(origin)) {
      plan.existing++;
      continue;
    }
    if (library.length + plan.entries.length >= LIB_MAX_ITEMS) {
      plan.overLimit++;
      continue;
    }
    known.add(origin);
    const plain = nameFromFile(file) || "Ref";
    const last = folderParts(folder).pop() ?? "";
    const wanted = (seen.get(normName(plain)) ?? 0) > 1 && last && !normName(plain).startsWith(normName(last)) ? cleanLibName(`${last} ${plain}`) : plain;
    const name = uniqueLibName(wanted, names);
    names.push({ name });
    if (folder) folders.add(folder);
    plan.entries.push({ index: f.index, kind, folder, name, origin });
  }
  plan.folders = [...folders].sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
  return plan;
}

/**
 * Anleitung für den Claude-Chat, der die Prompts schreibt: wie Referenzen aus der Bibliothek
 * angegeben werden. Steht wortgleich in docs/claude-ref-bibliothek.md (Test prüft das).
 */
export const LIB_GUIDE = `ANLEITUNG: Referenzen aus meiner Ref-Bibliothek

Ich erzeuge Videos mit MiniMax H3 über meine eigene App. Dort liegt eine Ref-Bibliothek: Bilder, Videos und Audios, jedes mit einem festen Namen. Die Liste steht ganz unten. Deine bisherigen Regeln für den Prompt (Blöcke, Dialog-Format usw.) gelten unverändert. Neu ist nur, wie du Referenzen angibst.

SO GIBST DU REFERENZEN AN
1. Direkt unter die Zeile "Clip <Nummer>" gehört bei jedem Clip eine Zeile
   Refs: Name 1, Name 2, Name 3
   mit allen Referenzen, die dieser Clip braucht, durch Komma getrennt. Braucht ein Clip keine, schreib "Refs: keine". Die Zeile fehlt nie. Nur wenn ich für einen Clip ausdrücklich einen Ref-Tab nenne, steht dort stattdessen "Ref-Tab <Nummer>" und im Prompt wie früher <Picture 1> usw. – nie beides im selben Clip.
2. Im Prompt-Text nennst du eine Referenz mit ihrem Namen in spitzen Klammern, z. B. <Mia Uniform>. Schreib nicht <Picture 1>, <Video 1> oder <Audio 1>: Die App rechnet die Namen selbst in diese Nummern um.
3. Jede Referenz aus der Refs-Zeile kommt im Prompt mindestens einmal als <Name> vor, damit das Modell weiß, wofür sie da ist. Umgekehrt steht jeder <Name> aus dem Prompt auch in der Refs-Zeile.
4. <Subject 1>, (S1), <d>...</d> und alle anderen Tags bleiben, wie du sie kennst.
5. Optional darunter eine Zeile "Dauer 8" (Sekunden, 2 bis 15), wenn der Clip eine eigene Länge braucht.

GRENZEN PRO CLIP
- Höchstens 9 Bilder, 3 Videos und 3 Audios, zusammen höchstens 12 Dateien.
- Ein Audio braucht mindestens ein Bild im selben Clip.
- Nimm nur, was im Clip wirklich zu sehen oder zu hören ist. Die Bibliothek ist viel größer als ein Clip.

NAMEN
- Schreib die Namen genau wie in der Liste. Erfinde keine neuen und wandle keine ab: Ein unbekannter Name stoppt den Clip.
- Du siehst die Dateien nicht. Was eine Referenz zeigt, steht in der Liste hinter dem Gedankenstrich. Fehlt die Beschreibung und der Name reicht dir nicht, frag mich, statt zu raten.
- Fehlt für eine Szene eine passende Referenz, sag es mir in einem Satz vor dem ersten Clip und schreib den Clip ohne sie.
- Die Überschriften in der Liste (Charaktere, Settings, auch mit Unterordnern wie "Serie / Charakter / Elsa") sind nur Ordner und gehören nicht zum Namen. Sie sagen dir aber, wozu eine Referenz gehört. "(Video)" und "(Audio)" hinter einem Namen gehören auch nicht dazu.

MEHRERE CLIPS
Schreib die Clips nacheinander in einen Code-Block. Jeder beginnt mit seiner Zeile "Clip <Nummer>", zwischen zwei Clips steht eine Zeile mit ---.

BEISPIEL (zeigt nur die Schreibweise der Referenzen, den Rest schreibst du wie gewohnt)
Clip 12
Refs: Mia Uniform, Strand Abend
Dauer 8

subject_definitions:
<Subject 1> is the woman from <Mia Uniform>.

summary:
<Subject 1> walks along the beach from <Strand Abend> at sunset.
(... die übrigen Blöcke ...)`;

/** Namen der Bibliothek nach Ordnern, eine Referenz pro Zeile, mit Beschreibung falls vorhanden */
export function libraryListText(library: LibRef[]): string {
  const kind = (it: LibRef) => (it.kind === "image" ? "" : it.kind === "video" ? " (Video)" : " (Audio)");
  const blocks = libFolders(library).map((folder) =>
    [`${folderParts(folder).join(" / ") || "Ohne Ordner"}:`, ...sortByName(library.filter((it) => it.folder === folder)).map((it) => `- ${it.name}${kind(it)}${it.desc ? ` — ${it.desc}` : ""}`)].join("\n"),
  );
  return ["MEINE REF-BIBLIOTHEK (ersetzt jede ältere Liste)", ...blocks].join("\n\n");
}

/** Alles zum Einfügen bei Claude: Anleitung + aktuelle Namensliste */
export const libraryGuideText = (library: LibRef[]) => `${LIB_GUIDE}\n\n${libraryListText(library)}`;

const KINDS = new Set(["image", "audio", "video"]);
const MODES = new Set(["video", "audio", "video_audio"]);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Bibliothek aus einer Anfrage: nur bekannte Felder, Namen eindeutig; Unsinn → null */
export function cleanLibrary(input: unknown): LibRef[] | null {
  if (!Array.isArray(input) || input.length > LIB_MAX_ITEMS) return null;
  const items: LibRef[] = [];
  const ids = new Set<string>();
  for (const r of input as Record<string, unknown>[]) {
    if (!r || typeof r.filename !== "string" || !r.filename || r.filename.length > 300 || !KINDS.has(r.kind as string)) return null;
    if (typeof r.id !== "string" || !/^[\w-]{1,32}$/.test(r.id) || ids.has(r.id)) return null;
    ids.add(r.id);
    const it: LibRef = {
      id: r.id,
      name: uniqueLibName(cleanLibName(r.name) || nameFromFile(r.filename), items),
      folder: cleanLibFolder(r.folder),
      ...(cleanLibDesc(r.desc) ? { desc: cleanLibDesc(r.desc) } : {}),
      kind: r.kind as H3Ref["kind"],
      filename: r.filename,
    };
    for (const k of ["trimStart", "trimEnd", "duration", "addedAt"] as const) if (num(r[k]) !== undefined) it[k] = num(r[k]);
    if (typeof r.origin === "string" && r.origin && r.origin.length <= 400) it.origin = r.origin;
    if (r.kind === "video" && MODES.has(r.mediaMode as string)) it.mediaMode = r.mediaMode as H3Ref["mediaMode"];
    items.push(it);
  }
  return items;
}

/** Auswahl aus einer Anfrage: nur IDs, die es gibt, ohne Doppelte */
export function cleanPick(input: unknown, library: LibRef[]): string[] {
  if (!Array.isArray(input)) return [];
  const ids = new Set(library.map((it) => it.id));
  return [...new Set(input.filter((x): x is string => typeof x === "string" && ids.has(x)))].slice(0, 40);
}
