import { createReadStream, promises as fs } from "node:fs";
import { type MutableFile, Storage } from "megajs";
import { cleanMegaName } from "../mega";
import { config } from "./config";
import { type MegaBackend, MegaError } from "./megaBackend";
import type { MegaTarget } from "./megaUploads";

// Anbindung an Mega über die (inoffizielle) Bibliothek megajs. Gespeichert wird nur die Sitzung
// (DATA_DIR/mega-session.json, Modus 600) – nie das Passwort.

interface Saved {
  email: string;
  session: { key: string; sid: string; name: string; user: string };
}

interface State {
  storage: Storage | null;
  connecting: Promise<Storage> | null;
  /** Wann der Dateibaum in `storage` zuletzt von Mega geholt wurde */
  loadedAt: number;
  warmFailedAt: number;
}

const g = globalThis as unknown as { __megaJs?: State };
const st = (g.__megaJs ??= { storage: null, connecting: null, loadedAt: 0, warmFailedAt: 0 });

const sessionFile = () => config.dataPath("mega-session.json");
const IMAGE = /\.(png|jpe?g|webp)$/i;
/** So lange darf ein Upload ohne jeden Fortschritt hängen, bevor er als fehlgeschlagen gilt */
const STALL_MS = 5 * 60_000;
const LOGIN_TIMEOUT_MS = 90_000;
/**
 * Mega liefert immer den Dateibaum des ganzen Kontos (alle Dateien, nicht nur Ordner) – bei einem
 * vollen Konto dauert das. Das Ordner-Fenster arbeitet deshalb mit dem Stand im Speicher und gleicht
 * nur im Hintergrund ab; ist der Stand jünger als das hier, wird gar nicht neu geholt.
 */
const FRESH_ENOUGH_MS = 20_000;
const WARM_RETRY_MS = 60_000;
/** Nur für Tests: anderer Mega-Server (mega-mock) statt g.api.mega.co.nz */
const gateway = () => (process.env.MEGA_GATEWAY ? { gateway: process.env.MEGA_GATEWAY } : {});

async function readSaved(): Promise<Saved | null> {
  try {
    const s = JSON.parse(await fs.readFile(sessionFile(), "utf8")) as Saved;
    return s?.session?.sid && s.session.key ? s : null;
  } catch {
    return null;
  }
}

async function dropSession() {
  st.storage = null;
  st.loadedAt = 0;
  await fs.rm(sessionFile(), { force: true });
}

/** Fehler von Mega/megajs in eine verständliche Meldung übersetzen */
async function translate(err: unknown, at: "login" | "use" = "use"): Promise<MegaError> {
  if (err instanceof MegaError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/ESID|EKEY \(-14\)/.test(msg) && at === "use") {
    await dropSession();
    return new MegaError("Mega-Sitzung abgelaufen – bitte neu anmelden", true);
  }
  if (/EMFAREQUIRED/.test(msg)) return new MegaError("Dieses Konto hat die Zwei-Faktor-Anmeldung an – bitte den 6-stelligen Code eingeben");
  if (at === "login" && /EFAILED|EEXPIRED/.test(msg)) return new MegaError("Zwei-Faktor-Code falsch oder abgelaufen");
  if (at === "login" && /ENOENT|invalid credentials|EARGS|EKEY/.test(msg)) return new MegaError("E-Mail oder Passwort falsch");
  if (/EINCOMPLETE/.test(msg)) return new MegaError("Mega-Konto ist noch nicht bestätigt (Bestätigungs-Mail von Mega)");
  if (/ETOOMANY|ERATELIMIT/.test(msg)) return new MegaError("Mega: zu viele Versuche – bitte später nochmal", true);
  if (/EBLOCKED/.test(msg)) return new MegaError("Mega hat dieses Konto gesperrt", true);
  if (/EOVERQUOTA|EGOINGOVERQUOTA|EPAYWALL/.test(msg)) return new MegaError("Mega-Speicher ist voll", true);
  if (/EACCESS/.test(msg)) return new MegaError("Mega: kein Zugriff auf diesen Ordner");
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(msg)) return new MegaError("Mega ist gerade nicht erreichbar – bitte nochmal versuchen");
  return new MegaError(`Mega: ${msg}`);
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new MegaError(message)), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Angemeldete Verbindung mit geladenem Dateibaum. maxAgeMs = wie alt der Stand im Speicher höchstens
 * sein darf (0 = auf jeden Fall neu von Mega holen). Während neu geholt wird, bleibt der alte Stand benutzbar.
 */
async function connect(maxAgeMs = Infinity): Promise<Storage> {
  if (st.storage && Date.now() - st.loadedAt <= maxAgeMs) return st.storage;
  if (st.connecting) return st.connecting;
  st.connecting = (async () => {
    const saved = await readSaved();
    if (!saved) throw new MegaError("Nicht bei Mega angemeldet", true);
    // jedes Mal ein frisches Objekt: megajs sammelt beim erneuten Laden sonst doppelte Einträge an
    const storage = Storage.fromJSON({ ...saved.session, options: { email: saved.email, keepalive: false, ...gateway() } as never });
    try {
      await withTimeout(storage.reload(true), LOGIN_TIMEOUT_MS, "Mega antwortet nicht – bitte nochmal versuchen");
    } catch (err) {
      throw await translate(err);
    }
    if (!storage.root) throw new MegaError("Mega: Cloud-Laufwerk nicht gefunden");
    st.storage = storage;
    st.loadedAt = Date.now();
    return storage;
  })();
  try {
    return await st.connecting;
  } finally {
    st.connecting = null;
  }
}

/** Ordner per ID – nur innerhalb der Cloud (nicht Papierkorb/Posteingang) */
function folderOf(storage: Storage, id: string | null): MutableFile {
  if (!id) return storage.root;
  const node = storage.files[id];
  if (!node?.directory) throw new MegaError("Ordner bei Mega nicht gefunden");
  for (let p: MutableFile | undefined = node; p; p = p.parent) if (p === storage.root) return node;
  throw new MegaError("Ordner bei Mega nicht gefunden");
}

const subfolder = (parent: MutableFile, name: string) => parent.children?.find((c) => c.directory && c.name === name);

/** Ordner `raw` in `parentId` – gibt es ihn schon, wird der genommen */
async function mkdirIn(storage: Storage, parentId: string | null, raw: string): Promise<{ id: string; name: string }> {
  const name = cleanMegaName(raw);
  if (!name) throw new MegaError("Name für den Ordner fehlt");
  const parent = folderOf(storage, parentId);
  try {
    const folder = subfolder(parent, name) ?? (await parent.mkdir(name));
    return { id: folder.nodeId as string, name };
  } catch (err) {
    throw await translate(err);
  }
}

/** Vorschaubilder, damit der Kunde im geteilten Ordner Bilder statt grauer Symbole sieht */
async function previews(source: Buffer | string): Promise<{ thumbnailImage: Buffer; previewImage: Buffer } | null> {
  try {
    const sharp = (await import("sharp")).default;
    const img = sharp(source, { limitInputPixels: 20_000 * 20_000 }).rotate();
    const [thumbnailImage, previewImage] = await Promise.all([
      img.clone().resize(240, 240, { fit: "cover", position: "attention" }).flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer(),
      img.clone().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer(),
    ]);
    return { thumbnailImage, previewImage };
  } catch {
    return null;
  }
}

function target(folder: MutableFile): MegaTarget {
  return {
    has: (name) => !!folder.children?.some((c) => !c.directory && c.name === name),
    async put(name, data, onBytes) {
      const size = Buffer.isBuffer(data) ? data.length : data.size;
      const extra = IMAGE.test(name) ? await previews(Buffer.isBuffer(data) ? data : data.path) : null;
      const send = (withPreviews: boolean) =>
        new Promise<void>((resolve, reject) => {
          let last = Date.now();
          let counted = 0;
          const watchdog = setInterval(() => {
            if (Date.now() - last > STALL_MS) fail(new MegaError("Mega antwortet nicht (Zeitüberschreitung)"));
          }, 15_000);
          const up = folder.upload({ name, size, ...(withPreviews && extra ? extra : {}) });
          const source = Buffer.isBuffer(data) ? null : createReadStream(data.path);
          let settled = false;
          const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            clearInterval(watchdog);
            source?.destroy();
            up.destroy();
            // was dieser Versuch schon als Fortschritt gemeldet hat, wieder abziehen
            onBytes?.(-counted);
            reject(err);
          };
          up.on("error", fail);
          up.on("complete", () => {
            if (settled) return;
            settled = true;
            clearInterval(watchdog);
            resolve();
          });
          if (source) {
            source.on("data", (chunk) => {
              last = Date.now();
              counted += chunk.length;
              onBytes?.(chunk.length);
            });
            source.on("error", fail);
            source.pipe(up);
          } else {
            up.end(data as Buffer);
            counted = size;
            onBytes?.(size);
          }
        });
      try {
        await send(true).catch(async (err) => {
          // Vorschaubilder sind nur Zugabe: klappt es mit ihnen nicht, die Datei einmal ohne hochladen
          if (!extra || (await translate(err)).fatal) throw err;
          await send(false);
        });
      } catch (err) {
        throw await translate(err);
      }
    },
    async link() {
      try {
        return await withTimeout(folder.link({ noKey: false }), LOGIN_TIMEOUT_MS, "Mega antwortet nicht – Link konnte nicht erzeugt werden");
      } catch (err) {
        throw await translate(err);
      }
    },
  };
}

export const megaJs: MegaBackend = {
  async status() {
    const saved = await readSaved();
    // Nach einem Neustart den Dateibaum schon vorladen, sobald der Check-Tab offen ist –
    // dann sind die Ordner da, wenn das Mega-Fenster aufgeht
    if (saved && !st.storage && !st.connecting && Date.now() - st.warmFailedAt > WARM_RETRY_MS) {
      connect().catch(() => {
        st.warmFailedAt = Date.now();
      });
    }
    return { connected: !!saved, email: saved?.email ?? null };
  },

  async login(rawEmail, password, code) {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !password) throw new MegaError("E-Mail und Passwort eingeben");
    const storage = new Storage({ email, password, ...(code?.trim() ? { secondFactorCode: code.trim() } : {}), keepalive: false, autologin: false, ...gateway() });
    try {
      await storage.ready;
      await withTimeout(storage.login(), LOGIN_TIMEOUT_MS, "Mega antwortet nicht – bitte nochmal versuchen");
    } catch (err) {
      throw await translate(err, "login");
    }
    const { key, sid, name, user } = storage.toJSON();
    const saved: Saved = { email, session: { key, sid, name, user } };
    const file = sessionFile();
    await fs.mkdir(config.dataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(saved), { mode: 0o600 });
    await fs.chmod(file, 0o600);
    st.storage = storage;
    st.loadedAt = Date.now();
  },

  async logout() {
    const storage = st.storage ?? (await connect().catch(() => null));
    // Sitzung auch bei Mega beenden; klappt das nicht, wird sie hier trotzdem vergessen
    if (storage) await withTimeout(storage.close(), 15_000, "").catch(() => {});
    await dropSession();
  },

  async folders(id, fresh) {
    const storage = await connect(fresh ? FRESH_ENOUGH_MS : Infinity);
    const node = folderOf(storage, id);
    const path = [];
    for (let p: MutableFile | undefined = node; p && p !== storage.root; p = p.parent) path.unshift({ id: p.nodeId ?? "", name: p.name ?? "?" });
    return {
      path: [{ id: "", name: "Cloud" }, ...path],
      folders: (node.children ?? [])
        .filter((c) => c.directory && c.nodeId)
        .map((c) => ({ id: c.nodeId as string, name: c.name ?? "?" }))
        .sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true })),
    };
  },

  async mkdir(parentId, raw) {
    return mkdirIn(await connect(), parentId, raw);
  },

  async open(parentId, name) {
    // Stand frisch holen: Was im Zielordner schon liegt, entscheidet, was übersprungen wird
    // Anlegen und Hochladen auf demselben Stand, auch wenn das Fenster währenddessen im Hintergrund abgleicht
    const storage = await connect(0);
    const { id } = await mkdirIn(storage, parentId, name);
    return target(folderOf(storage, id));
  },
};
