import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import { type CheckItem, type CheckSet, checkKind, cleanCustomer, cleanFileTitle, cleanSetName, filesNamed, freeName, titledName } from "../check";
import { config } from "./config";
import type { FileRef } from "./outputs";
import { listMedia, resolveOutputFile, resolveOutputFolder } from "./zip";

// Tab „Check“: DATA_DIR/check/<Set>/<Datei>. Fertige Sets werden aus der Galerie hierher kopiert
// und Bild für Bild aussortiert. ✗ legt die Datei in <Set>/.trash (Rückgängig möglich, nach 7 Tagen
// endgültig weg), ✓ merkt sie in <Set>/.state.json als behalten.

export const checkRoot = () => config.dataPath("check");
const TRASH = ".trash";
const STATE = ".state.json";
const TRASH_MAX_AGE_MS = 7 * 24 * 3600_000;

export class CheckError extends Error {}

function setDir(set: string): string {
  if (!set || cleanSetName(set) !== set) throw new CheckError("Ungültiger Set-Name");
  return path.join(checkRoot(), set);
}

const validFile = (file: string) => !!file && file === path.basename(file) && !file.startsWith(".") && !!checkKind(file);

/** Datei im Set (oder in dessen Papierkorb) – null, wenn der Name ungültig ist */
export function checkFilePath(set: string, file: string, trash = false): string | null {
  try {
    if (!validFile(file)) return null;
    return trash ? path.join(setDir(set), TRASH, file) : path.join(setDir(set), file);
  } catch {
    return null;
  }
}

// Schnelles Tippen schickt mehrere Aktionen fast gleichzeitig – je Set nacheinander abarbeiten
const queues = new Map<string, Promise<unknown>>();
function serial<T>(set: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(set) ?? Promise.resolve()).then(fn, fn);
  queues.set(
    set,
    run.catch(() => {}),
  );
  return run;
}

/** Mehrere Sets zugleich sperren – immer in derselben Reihenfolge, damit sich zwei Aufrufe nicht gegenseitig blockieren */
function serialAll<T>(sets: string[], fn: () => Promise<T>): Promise<T> {
  const [first, ...rest] = [...new Set(sets)].sort();
  return serial(first, () => (rest.length ? serialAll(rest, fn) : fn()));
}

const isDir = (dir: string) => fs.stat(dir).then((s) => s.isDirectory(), () => false);

interface SetState {
  /** was schon ✓ hat */
  kept: Set<string>;
  /** für wen das Set ist */
  customer: string;
  /** liegt unter „Own“ */
  own: boolean;
  /** Titel, nach dem die Dateien benannt wurden („Rapunzel“ → Rapunzel 1 …) */
  title: string;
  /** heutiger Dateiname → Name, unter dem die Datei aus der Galerie kam (nur wo er sich geändert hat) */
  orig: Record<string, string>;
}

async function readState(dir: string): Promise<SetState> {
  try {
    const s = JSON.parse(await fs.readFile(path.join(dir, STATE), "utf8")) as { kept?: unknown; customer?: unknown; own?: unknown; title?: unknown; orig?: unknown };
    const orig: Record<string, string> = {};
    if (s.orig && typeof s.orig === "object" && !Array.isArray(s.orig)) for (const [k, v] of Object.entries(s.orig)) if (typeof v === "string") orig[k] = v;
    return { kept: new Set(Array.isArray(s.kept) ? s.kept.map(String) : []), customer: cleanCustomer(s.customer), own: s.own === true, title: cleanFileTitle(s.title), orig };
  } catch {
    return { kept: new Set(), customer: "", own: false, title: "", orig: {} };
  }
}

/** Nur das Genannte ändern – der Rest des Stands bleibt */
async function writeState(dir: string, patch: Partial<SetState>) {
  const s = { ...(await readState(dir)), ...patch };
  const tmp = path.join(dir, `${STATE}.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify({
      kept: [...s.kept],
      ...(s.customer ? { customer: s.customer } : {}),
      ...(s.own ? { own: true } : {}),
      ...(s.title ? { title: s.title } : {}),
      ...(Object.keys(s.orig).length ? { orig: s.orig } : {}),
    }),
  );
  await fs.rename(tmp, path.join(dir, STATE));
}

const readKept = async (dir: string) => (await readState(dir)).kept;
const writeKept = (dir: string, kept: Set<string>) => writeState(dir, { kept });

async function mediaIn(dir: string): Promise<{ name: string; kind: "image" | "video"; size: number; mtime: number }[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const kind = checkKind(name);
    if (!kind || name.startsWith(".")) continue;
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (st?.isFile()) out.push({ name, kind, size: st.size, mtime: st.mtimeMs });
  }
  // bild_2 vor bild_10
  return out.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
}

async function purgeOldTrash(dir: string) {
  const trash = path.join(dir, TRASH);
  for (const f of await mediaIn(trash)) if (Date.now() - f.mtime > TRASH_MAX_AGE_MS) await fs.unlink(path.join(trash, f.name)).catch(() => {});
}

export async function listSets(): Promise<CheckSet[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(checkRoot(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: CheckSet[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || cleanSetName(e.name) !== e.name) continue;
    const dir = path.join(checkRoot(), e.name);
    await purgeOldTrash(dir);
    const files = await mediaIn(dir);
    const { kept, customer, own, title } = await readState(dir);
    const st = await fs.stat(dir);
    out.push({
      customer,
      own,
      title,
      named: filesNamed(
        title,
        files.map((f) => f.name),
      ),
      name: e.name,
      count: files.length,
      bytes: files.reduce((s, f) => s + f.size, 0),
      kept: files.filter((f) => kept.has(f.name)).length,
      trash: (await mediaIn(path.join(dir, TRASH))).length,
      cover: files.find((f) => f.kind === "image")?.name ?? null,
      updatedAt: st.mtimeMs,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listItems(set: string): Promise<{ items: CheckItem[]; trash: number; title: string; named: boolean }> {
  const dir = setDir(set);
  await fs.access(dir).catch(() => {
    throw new CheckError(`Set „${set}“ gibt es nicht`);
  });
  const { kept, title } = await readState(dir);
  const items = (await mediaIn(dir)).map((f) => ({ name: f.name, kind: f.kind, size: f.size, kept: kept.has(f.name) }));
  return {
    items,
    trash: (await mediaIn(path.join(dir, TRASH))).length,
    title,
    named: filesNamed(
      title,
      items.map((i) => i.name),
    ),
  };
}

/** Gleicher Inhalt? (nur bei gleicher Größe aufgerufen) – stückweise, damit auch große Videos gehen */
async function sameContent(a: string, b: string): Promise<boolean> {
  const [fa, fb] = await Promise.all([fs.open(a, "r"), fs.open(b, "r")]);
  try {
    const ba = Buffer.alloc(1 << 20);
    const bb = Buffer.alloc(1 << 20);
    for (;;) {
      const [ra, rb] = await Promise.all([fa.read(ba, 0, ba.length, null), fb.read(bb, 0, bb.length, null)]);
      if (ra.bytesRead !== rb.bytesRead || !ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) return false;
      if (!ra.bytesRead) return true;
    }
  } finally {
    await Promise.all([fa.close(), fb.close()]);
  }
}

/** „a.png“ und die Ausweichnamen „a_2.png“, „a_3.png“ … */
function nameVariants(name: string): RegExp {
  const dot = name.lastIndexOf(".");
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${esc(dot > 0 ? name.slice(0, dot) : name)}(_\\d+)?${esc(dot > 0 ? name.slice(dot) : "")}$`);
}

/**
 * Aus der Galerie nach Check kopieren: ganze Ordner (jeder wird ein Set, „wai/x“ → „wai_x“) und/oder
 * einzelne Dateien in das Set `name`. Die Galerie bleibt, wie sie ist. Was schon im Set oder in dessen
 * Papierkorb liegt (gleicher Name, gleicher Inhalt), wird übersprungen – nochmal schicken verdoppelt
 * nichts und holt Aussortiertes nicht zurück.
 */
export async function copyToCheck(input: {
  folders?: string[];
  files?: FileRef[];
  name?: string;
  /** Kundenname je Galerie-Ordner (Schlüssel wie in `folders`) */
  customers?: Record<string, unknown>;
  /** Kundenname für das Set aus `files` */
  customer?: unknown;
}): Promise<{ sets: string[]; copied: number; skipped: number; failed: string[] }> {
  const root = path.resolve(config.outputDir);
  const trimSlash = (f: unknown) => String(f ?? "").trim().replace(/^\/+|\/+$/g, "");
  const byFolder = new Map(Object.entries(input.customers ?? {}).map(([f, c]) => [trimSlash(f), cleanCustomer(c)]));
  // Set → Kundenname; leer = nichts angegeben, ein schon eingetragener Name bleibt dann stehen
  const customers = new Map<string, string>();
  const plan: { set: string; ref: FileRef; abs: string; size: number }[] = [];

  const folders = [...new Set((input.folders ?? []).map((f) => String(f ?? "").trim().replace(/^\/+|\/+$/g, "")))];
  // Unterordner eines ebenfalls gewählten Ordners gehören zu dessen Set
  const top = folders.filter((f) => !folders.some((o) => o !== f && f.startsWith(o + "/")));
  for (const folder of top) {
    const dir = folder ? resolveOutputFolder(folder) : null;
    const set = cleanSetName(folder);
    if (!dir || !set) throw new CheckError(`Ungültiger Ordner „${folder}“`);
    if (byFolder.get(folder)) customers.set(set, byFolder.get(folder) as string);
    for (const m of await listMedia(dir)) {
      if (!checkKind(m.abs)) continue;
      plan.push({ set, abs: m.abs, size: m.size, ref: { filename: path.basename(m.abs), subfolder: path.relative(root, path.dirname(m.abs)).split(path.sep).join("/") } });
    }
  }

  if (input.files?.length) {
    const set = cleanSetName(input.name ?? "");
    if (!set) throw new CheckError("Name für das Set fehlt");
    if (cleanCustomer(input.customer)) customers.set(set, cleanCustomer(input.customer));
    for (const f of input.files) {
      const abs = resolveOutputFile(f.subfolder ?? "", f.filename ?? "");
      if (!abs || !checkKind(abs)) continue;
      const st = await fs.stat(abs).catch(() => null);
      if (st?.isFile()) plan.push({ set, abs, size: st.size, ref: { filename: f.filename, subfolder: f.subfolder ?? "" } });
    }
  }
  if (!plan.length) throw new CheckError("Keine Bilder oder Videos zum Kopieren gefunden");

  const failed: string[] = [];
  let copied = 0;
  let skipped = 0;
  const sets = [...new Set(plan.map((p) => p.set))];
  for (const set of sets) {
    await serial(set, async () => {
      const dir = setDir(set);
      await fs.mkdir(dir, { recursive: true });
      if (customers.get(set)) await writeState(dir, { customer: customers.get(set) });
      const trash = path.join(dir, TRASH);
      // Stand vor diesem Aufruf: nur damit wird verglichen (zwei verschiedene Quellen mit gleichem Namen kommen beide mit)
      // wurden die Dateien im Set inzwischen umbenannt („Rapunzel 1“), zählt der Name, unter dem sie kamen
      const { orig } = await readState(dir);
      const before = [...(await mediaIn(dir)).map((f) => ({ ...f, abs: path.join(dir, f.name) })), ...(await mediaIn(trash)).map((f) => ({ ...f, abs: path.join(trash, f.name) }))].map((f) => ({
        ...f,
        came: orig[f.name] ?? f.name,
      }));
      const taken = new Set(before.map((f) => f.name));
      for (const p of plan.filter((x) => x.set === set)) {
        try {
          const variants = nameVariants(p.ref.filename);
          let known = false;
          for (const f of before) {
            if (f.size === p.size && variants.test(f.came) && (await sameContent(p.abs, f.abs))) {
              known = true;
              break;
            }
          }
          if (known) {
            skipped++;
            continue;
          }
          const name = freeName(p.ref.filename, taken);
          // FICLONE: auf Dateisystemen, die es können, kostet die Kopie keinen Platz
          await fs.copyFile(p.abs, path.join(dir, name), fsConstants.COPYFILE_FICLONE);
          taken.add(name);
          copied++;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") failed.push(`${p.ref.subfolder}/${p.ref.filename}: ${(err as Error).message}`);
        }
      }
    });
  }
  return { sets, copied, skipped, failed };
}

/** ✓ behalten */
export function keepItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    if (!abs || !(await fs.stat(abs).then((s) => s.isFile(), () => false))) throw new CheckError("Datei gibt es nicht mehr");
    const dir = setDir(set);
    const kept = await readKept(dir);
    kept.add(file);
    await writeKept(dir, kept);
  });
}

/** ✗ aussortieren: in den Papierkorb des Sets */
export function dropItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    const dest = checkFilePath(set, file, true);
    if (!abs || !dest) throw new CheckError("Ungültige Datei");
    await fs.mkdir(path.dirname(dest), { recursive: true });
    try {
      await fs.rename(abs, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CheckError("Datei gibt es nicht mehr");
      throw err;
    }
    // Zeitpunkt des Aussortierens – danach richtet sich das automatische Leeren
    const now = new Date();
    await fs.utimes(dest, now, now).catch(() => {});
    const dir = setDir(set);
    const kept = await readKept(dir);
    if (kept.delete(file)) await writeKept(dir, kept);
  });
}

/** Rückgängig: aus dem Papierkorb zurückholen bzw. ✓ wieder aufheben */
export function undoItem(set: string, file: string) {
  return serial(set, async () => {
    const abs = checkFilePath(set, file);
    const trashed = checkFilePath(set, file, true);
    if (!abs || !trashed) throw new CheckError("Ungültige Datei");
    await fs.rename(trashed, abs).catch((err) => {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    });
    const dir = setDir(set);
    const kept = await readKept(dir);
    if (kept.delete(file)) await writeKept(dir, kept);
  });
}

/** Kundenname eines Sets eintragen, ändern oder (leer) entfernen */
export function setCustomer(set: string, raw: unknown): Promise<string> {
  return serial(set, async () => {
    const dir = setDir(set);
    if (!(await fs.stat(dir).then((s) => s.isDirectory(), () => false))) throw new CheckError("Set gibt es nicht mehr");
    const customer = cleanCustomer(raw);
    await writeState(dir, { customer });
    return customer;
  });
}

/** Für wen das Set ist („“ = nicht eingetragen oder Set unbekannt) */
export async function customerOf(set: string): Promise<string> {
  try {
    return (await readState(setDir(set))).customer;
  } catch {
    return "";
  }
}

/** Set nach „Own“ legen (darum kümmert sich der Besitzer selbst) oder von dort zurück nach Customs/General */
export function setOwn(set: string, own: boolean): Promise<boolean> {
  return serial(set, async () => {
    const dir = setDir(set);
    if (!(await isDir(dir))) throw new CheckError("Set gibt es nicht mehr");
    await writeState(dir, { own });
    return own;
  });
}

/**
 * Zwei Sets zusammenlegen: alles aus `from` wandert nach `into`, `from` gibt es danach nicht mehr
 * („Set_1_bonus“ → „Set_1“). ✓ und Aussortiertes ziehen mit um. Gleicher Name mit anderem Inhalt
 * bekommt einen freien Namen; liegt dieselbe Datei schon im Ziel, bleibt sie dort nur einmal.
 * Kunde: der des Ziels – hat das Ziel keinen, der des verschobenen Sets.
 */
export async function mergeSets(from: string, into: string): Promise<{ moved: number; duplicates: number; customer: string }> {
  const src = setDir(from);
  const dest = setDir(into);
  if (from === into) throw new CheckError("Ein Set lässt sich nicht mit sich selbst zusammenlegen");
  return serialAll([from, into], async () => {
    if (!(await isDir(src))) throw new CheckError(`Set „${from}“ gibt es nicht mehr`);
    if (!(await isDir(dest))) throw new CheckError(`Set „${into}“ gibt es nicht mehr`);
    const [a, b] = [await readState(src), await readState(dest)];
    const kept = new Set(b.kept);
    const orig = { ...b.orig };
    const have = (await mediaIn(dest)).map((f) => ({ ...f, abs: path.join(dest, f.name), came: b.orig[f.name] ?? f.name }));
    // Namen müssen über Set und Papierkorb hinweg eindeutig sein – sonst überschreibt „Rückgängig“ etwas
    const taken = new Set([...have.map((f) => f.name), ...(await mediaIn(path.join(dest, TRASH))).map((f) => f.name)]);
    let moved = 0;
    let duplicates = 0;
    for (const f of await mediaIn(src)) {
      const abs = path.join(src, f.name);
      const came = a.orig[f.name] ?? f.name;
      const variants = nameVariants(came);
      let twin: string | null = null;
      for (const d of have) {
        if (d.size === f.size && variants.test(d.came) && (await sameContent(abs, d.abs))) {
          twin = d.name;
          break;
        }
      }
      if (twin) {
        // dieselbe Datei liegt schon im Ziel: nicht doppelt – ein ✓ zählt aber
        if (a.kept.has(f.name)) kept.add(twin);
        await fs.unlink(abs);
        duplicates++;
        continue;
      }
      const name = freeName(f.name, taken);
      await fs.rename(abs, path.join(dest, name));
      taken.add(name);
      if (a.kept.has(f.name)) kept.add(name);
      if (came !== name) orig[name] = came;
      moved++;
    }
    // Aussortiertes mitnehmen; der Zeitstempel bleibt, die 7 Tage laufen also weiter
    const trashed = await mediaIn(path.join(src, TRASH));
    if (trashed.length) await fs.mkdir(path.join(dest, TRASH), { recursive: true });
    for (const f of trashed) {
      const name = freeName(f.name, taken);
      await fs.rename(path.join(src, TRASH, f.name), path.join(dest, TRASH, name));
      taken.add(name);
      const came = a.orig[f.name] ?? f.name;
      if (came !== name) orig[name] = came;
    }
    const customer = b.customer || a.customer;
    await writeState(dest, { kept, customer, orig });
    await fs.rm(src, { recursive: true, force: true });
    // Ziel als „zuletzt geändert“ nach oben holen
    const now = new Date();
    await fs.utimes(dest, now, now).catch(() => {});
    return { moved, duplicates, customer };
  });
}

/**
 * Alle Dateien des Sets der Reihe nach durchbenennen: „Rapunzel“ → Rapunzel 1.png, Rapunzel 2.png …
 * (Reihenfolge wie in der Prüfung, Endung bleibt, ✓ bleiben). Nochmal aufrufen schließt Lücken,
 * die durchs Aussortieren entstanden sind. Aussortiertes behält seinen Namen – nur wo er mit einem
 * neuen zusammenfiele, weicht es aus, damit „Rückgängig“ nichts überschreibt.
 */
export function titleFiles(set: string, raw: unknown): Promise<{ title: string; count: number; renamed: number }> {
  return serial(set, async () => {
    const dir = setDir(set);
    if (!(await isDir(dir))) throw new CheckError(`Set „${set}“ gibt es nicht mehr`);
    const title = cleanFileTitle(raw);
    if (!title) throw new CheckError("Titel fehlt – z. B. „Rapunzel“ (Buchstaben, Ziffern, Leerzeichen)");
    const files = await mediaIn(dir);
    if (!files.length) throw new CheckError("Das Set ist leer");
    const st = await readState(dir);
    const ext = (name: string) => name.slice(name.lastIndexOf("."));
    const plan = files.map((f, i) => ({ from: f.name, to: titledName(title, i + 1, ext(f.name)) }));
    const targets = new Set(plan.map((p) => p.to));
    const orig: Record<string, string> = {};
    const keep = (name: string, was: string) => {
      const came = st.orig[was] ?? was;
      if (came !== name) orig[name] = came;
    };

    // Aussortiertes, das so heißt wie ein neuer Name, weicht aus
    const trashDir = path.join(dir, TRASH);
    const trashed = (await mediaIn(trashDir)).map((f) => f.name);
    const taken = new Set([...targets, ...trashed]);
    for (const name of trashed) {
      if (!targets.has(name)) {
        keep(name, name);
        continue;
      }
      const free = freeName(name, taken);
      await fs.rename(path.join(trashDir, name), path.join(trashDir, free));
      taken.add(free);
      keep(free, name);
    }

    // erst alle auf Zwischennamen, dann auf die neuen: so überschreibt „Titel 2 → Titel 1“ nichts
    const movers = plan.filter((p) => p.from !== p.to);
    const tmp = `umbenennen-${randomUUID().slice(0, 8)}-`;
    for (const [i, p] of movers.entries()) await fs.rename(path.join(dir, p.from), path.join(dir, `${tmp}${i}${ext(p.from)}`));
    for (const [i, p] of movers.entries()) await fs.rename(path.join(dir, `${tmp}${i}${ext(p.from)}`), path.join(dir, p.to));

    for (const p of plan) keep(p.to, p.from);
    const kept = new Set(plan.filter((p) => st.kept.has(p.from)).map((p) => p.to));
    await writeState(dir, { kept, title, orig });
    return { title, count: plan.length, renamed: movers.length };
  });
}

/** Set umbenennen. Gibt den Namen zurück, wie er gespeichert wurde („Max Set“ → „Max_Set“). */
export async function renameSet(set: string, raw: unknown): Promise<string> {
  const src = setDir(set);
  const name = cleanSetName(typeof raw === "string" ? raw : "");
  if (!name) throw new CheckError("Name fehlt – erlaubt sind Buchstaben, Ziffern, - _ und .");
  if (name === set) return name;
  const dest = setDir(name);
  return serialAll([set, name], async () => {
    if (!(await isDir(src))) throw new CheckError(`Set „${set}“ gibt es nicht mehr`);
    if (await fs.stat(dest).then(() => true, () => false)) throw new CheckError(`Ein Set „${name}“ gibt es schon – zum Zusammenführen „In anderes Set“ benutzen`);
    await fs.rename(src, dest);
    return name;
  });
}

/** Nochmal prüfen: alle ✓ aufheben (Papierkorb bleibt) */
export function resetSet(set: string) {
  return serial(set, () => writeKept(setDir(set), new Set()));
}

/** Papierkorb des Sets endgültig leeren */
export function purgeTrash(set: string) {
  return serial(set, async () => {
    const trash = path.join(setDir(set), TRASH);
    const n = (await mediaIn(trash)).length;
    await fs.rm(trash, { recursive: true, force: true });
    return n;
  });
}

/** Ganzes Set löschen (inkl. Papierkorb) */
export function deleteSet(set: string) {
  return serial(set, () => fs.rm(setDir(set), { recursive: true, force: true }));
}

/** Dateien des Sets für die ZIP (ohne Papierkorb) */
export async function setFiles(set: string): Promise<{ abs: string; rel: string; size: number }[]> {
  const dir = setDir(set);
  return (await mediaIn(dir)).map((f) => ({ abs: path.join(dir, f.name), rel: `${set}/${f.name}`, size: f.size }));
}
