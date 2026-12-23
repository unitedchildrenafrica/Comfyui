import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, promises as fs } from "node:fs";
import path from "node:path";
import { type MegaFolder, cleanMegaName } from "../mega";
import { config } from "./config";
import { type MegaBackend, MegaError } from "./megaBackend";
import type { MegaTarget } from "./megaUploads";

// Anbindung an Mega über MEGAcmd, das offizielle Kommandozeilen-Programm von Mega (Paket „megacmd“,
// wird von server/setup-server.sh installiert). Die App ruft nur dessen Befehle auf (mega-exec login,
// ls, mkdir, put, export …); angemeldet ist MEGAcmd selbst, seine Sitzung liegt in
// DATA_DIR/megacmd-home/.megaCmd. Die App speichert nur die E-Mail (DATA_DIR/mega-account.json) –
// nie das Passwort. Gelöscht oder überschrieben wird bei Mega nichts.
//
// Ordner-IDs sind die Kette der Mega-Handles von oben nach unten („AbCdEfGh/IjKlMnOp“): MEGAcmd kann
// einen Ordner direkt über sein Handle ansprechen (H:IjKlMnOp), und aus der Kette ergibt sich der Pfad.

interface Result {
  code: number;
  out: string;
  err: string;
}

interface PendingLogin {
  key: string;
  child: ChildProcessWithoutNullStreams;
  done: Promise<Result>;
}

interface State {
  /** Anmeldung, bei der MEGAcmd gerade auf den Zwei-Faktor-Code wartet */
  pending: PendingLogin | null;
  /** „cd“ + „mkdir“ nacheinander – das Arbeitsverzeichnis von MEGAcmd gibt es nur einmal */
  lock: Promise<unknown>;
  verifiedAt: number;
  /** Ordner-ID → Name, damit ein Klick im Ordner-Fenster nur einen Aufruf braucht */
  names: Map<string, string>;
  tmpCleaned: boolean;
  /** läuft, solange auf das Wiederaufnehmen der Sitzung gewartet wird (alle Wartenden teilen sich das) */
  resume?: Promise<boolean> | null;
}

const g = globalThis as unknown as { __megaCmd?: State };
const st = (g.__megaCmd ??= { pending: null, lock: Promise.resolve(), verifiedAt: 0, names: new Map(), tmpCleaned: false, resume: null });

const home = () => config.dataPath("megacmd-home");
const accountFile = () => config.dataPath("mega-account.json");
const tmpRoot = () => config.dataPath("megacmd-tmp");
/** Nur für Tests: Ordner mit einem nachgebauten mega-exec */
const exe = () => (process.env.MEGA_CMD_DIR ? path.join(process.env.MEGA_CMD_DIR, "mega-exec") : "mega-exec");

const HANDLE = /^[A-Za-z0-9_-]{8}$/;
const QUICK_MS = 2 * 60_000;
/** Anmelden lädt den Dateibaum des ganzen Kontos – bei einem vollen Konto dauert das */
const LOGIN_MS = 5 * 60_000;
/** So lange darf ein Upload ohne jedes Lebenszeichen hängen */
const STALL_MS = 15 * 60_000;
const VERIFY_MS = 60_000;
/** So lange darf MEGAcmd nach einem Neustart brauchen, bis das Konto wieder geladen ist */
const RESUME_MS = 3 * 60_000;
/** Nur für Tests kürzer */
const resumePollMs = () => Number(process.env.MEGA_RESUME_POLL_MS) || 2000;

const NOT_INSTALLED = "MEGAcmd ist auf dem Server nicht installiert – auf dem Server einmal bash /root/setup-server.sh ausführen";
const NEED_CODE = "Dieses Konto hat die Zwei-Faktor-Anmeldung an – bitte den 6-stelligen Code eingeben";
const NOT_FOUND = "Ordner bei Mega nicht gefunden";
const STILL_LOADING = "Mega lädt nach dem Neustart noch das Konto – bitte in ein paar Minuten nochmal starten";

function start(cmd: string, args: string[], opts: { onData?: (text: string) => void; timeoutMs?: number; stallMs?: number; keepStdin?: boolean } = {}) {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const child = spawn(exe(), [cmd, ...args], { env: { ...process.env, HOME: home() }, stdio: ["pipe", "pipe", "pipe"] });
  const done = new Promise<Result>((resolve, reject) => {
    let out = "";
    let err = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new MegaError("Mega antwortet nicht (Zeitüberschreitung)"));
      }, ms);
    };
    arm(opts.stallMs ?? opts.timeoutMs ?? QUICK_MS);
    const feed = (which: "out" | "err") => (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (which === "out") out += text;
      else err += text;
      if (opts.stallMs) arm(opts.stallMs);
      opts.onData?.(text);
    };
    child.stdout.on("data", feed("out"));
    child.stderr.on("data", feed("err"));
    child.stdin.on("error", () => {});
    // Rückfragen von MEGAcmd soll nur die Anmeldung beantworten – alles andere bekommt sofort „keine Eingabe“ statt zu hängen
    if (!opts.keepStdin) child.stdin.end();
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new MegaError((e as NodeJS.ErrnoException).code === "ENOENT" ? NOT_INSTALLED : `MEGAcmd lässt sich nicht starten: ${e.message}`, true));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out, err });
    });
  });
  return { child, done };
}

const run = (cmd: string, args: string[], opts?: Parameters<typeof start>[2]) => start(cmd, args, opts).done;

/** Was MEGAcmd gemeldet hat – ohne Zeitstempel, Fortschrittsbalken und Start-Hinweis */
function said(r: Result): string {
  const lines = `${r.err}\n${r.out}`
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !l.includes("||") && !/^\[Initiating MEGAcmd server/.test(l));
  const errors = lines.map((l) => /^\[\S+\s+\w+\s+(?:ERR|err)\s+(.*)\]$/.exec(l)?.[1]).filter((l): l is string => !!l);
  return (errors.length ? errors : lines.slice(-1)).join(" – ");
}

const notLoggedIn = (r: Result) => r.code === 57 || /Not logged in/i.test(said(r));

/** Hat MEGAcmd eine gespeicherte Sitzung? Beim Abmelden (auch wenn Mega die Sitzung ablehnt) leert MEGAcmd die Datei. */
async function hasSession(): Promise<boolean> {
  try {
    return (await fs.readFile(path.join(home(), ".megaCmd", "session"), "utf8")).trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Nach jedem Neustart (der App – ihr Dienst nimmt MEGAcmd mit – oder nur von MEGAcmd) nimmt MEGAcmd seine
 * Sitzung wieder auf und lädt den Dateibaum des Kontos. Befehle warten darauf nur rund 7 s
 * (RESUME_SESSION_TIMEOUT im Quellcode von MEGAcmd) und melden danach „Not logged in“, obwohl die Sitzung
 * gleich wieder da ist. Solange MEGAcmd noch eine gespeicherte Sitzung hat, ist das kein Abmelden:
 * hier wird gewartet, bis whoami das Konto nennt.
 * true = angemeldet, false = MEGAcmd hat keine Sitzung (mehr). Dauert es zu lange: Fehler.
 */
function resumed(): Promise<boolean> {
  return (st.resume ??= (async () => {
    const until = Date.now() + RESUME_MS;
    for (;;) {
      if (!(await hasSession())) return false;
      if (emailOf(await run("whoami", []))) return true;
      if (Date.now() > until) throw new MegaError(STILL_LOADING, true);
      await new Promise((r) => setTimeout(r, resumePollMs()));
    }
  })().finally(() => {
    st.resume = null;
  }));
}

/** Befehl, der eine Anmeldung braucht: nimmt MEGAcmd seine Sitzung gerade erst wieder auf, abwarten und nochmal */
async function use(cmd: string, args: string[], opts?: Parameters<typeof start>[2]): Promise<Result> {
  const r = await run(cmd, args, opts);
  if (!notLoggedIn(r) || !(await hasSession())) return r;
  console.log(`[mega] MEGAcmd nimmt seine Sitzung noch auf – „${cmd}“ wartet`);
  return (await resumed()) ? run(cmd, args, opts) : r;
}

async function readAccount(): Promise<string | null> {
  try {
    return String((JSON.parse(await fs.readFile(accountFile(), "utf8")) as { email?: unknown }).email ?? "") || null;
  } catch {
    return null;
  }
}

async function saveAccount(email: string) {
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.writeFile(accountFile(), JSON.stringify({ email }), { mode: 0o600 });
  st.verifiedAt = Date.now();
}

async function dropAccount() {
  st.names.clear();
  await fs.rm(accountFile(), { force: true });
}

/** Fehlgeschlagenen Aufruf in eine verständliche Meldung übersetzen */
async function failure(r: Result, at: "login" | "use" = "use"): Promise<MegaError> {
  const msg = said(r);
  if (at === "use" && notLoggedIn(r)) {
    // MEGAcmd hat seine Sitzung noch – es lädt nur (noch) das Konto. Die Anmeldung der App bleibt.
    if (await hasSession()) return new MegaError(STILL_LOADING, true);
    const had = await readAccount();
    await dropAccount();
    return new MegaError(had ? "Mega-Sitzung beendet – bitte neu anmelden" : "Nicht bei Mega angemeldet", true);
  }
  if (/invalid email or password/i.test(msg)) return new MegaError("E-Mail oder Passwort falsch");
  if (/incorrect authentication|invalid authentication code/i.test(msg)) return new MegaError("Zwei-Faktor-Code falsch oder abgelaufen");
  if (/unconfirmed account/i.test(msg)) return new MegaError("Mega-Konto ist noch nicht bestätigt (Bestätigungs-Mail von Mega)");
  if (/blocked|suspended/i.test(msg)) return new MegaError(`Mega hat dieses Konto gesperrt (${msg})`, true);
  if (/quota|storage (?:is )?full|paywall/i.test(msg)) return new MegaError("Mega-Speicher ist voll", true);
  if (/too many|rate limit/i.test(msg)) return new MegaError("Mega: zu viele Versuche – bitte später nochmal", true);
  if (/couldn't find|not found|no such file/i.test(msg)) return new MegaError(NOT_FOUND);
  if (/access denied|permission/i.test(msg)) return new MegaError("Mega: kein Zugriff auf diesen Ordner");
  if (/unable to connect|no internet|network|dns|timed? ?out|connection/i.test(msg)) return new MegaError("Mega ist gerade nicht erreichbar – bitte nochmal versuchen");
  return new MegaError(`Mega: ${msg || `Fehler ${r.code}`}`);
}

const emailOf = (r: Result) => (r.code === 0 ? (/Account e-mail:\s*(\S+)/i.exec(r.out)?.[1].toLowerCase() ?? null) : null);

/**
 * MEGAcmd hängt alle Argumente zu einer Zeile zusammen (in Anführungszeichen nur, wenn ein Leerzeichen
 * drin ist) und zerlegt sie im Hintergrunddienst wieder. Nicht alles kommt dabei heil an: ein " zusammen
 * mit einem Leerzeichen beendet das Argument vorzeitig, ein Anfang mit " oder ' wird abgeschnitten, ein
 * Anfang mit - gilt als Option. Solche Werte gehen gar nicht erst raus.
 */
const mangled = (arg: string) => /^[-'"]/.test(arg) || (arg.includes(" ") && arg.includes('"')) || /[\u0000-\u001f\u007f]/.test(arg);

interface Row {
  /** d = Ordner, - = Datei */
  type: string;
  handle: string;
  name: string;
}

/** Inhalt eines Ordners: „/“ = oberste Ebene der Cloud, sonst H:<Handle> */
async function list(where: string): Promise<Row[]> {
  const r = await use("ls", ["-l", "--show-handles", "--time-format=ISO6081_WITH_TIME", where]);
  if (r.code !== 0) throw await failure(r);
  const rows: Row[] = [];
  for (const line of r.out.split(/\r?\n/)) {
    // FLAGS VERS SIZE DATE HANDLE NAME, z. B. „d---    -            - 2026-12-21T10:00:00 H:AbCdEfGh Customs“
    const m = /^([-drbix])(?:e[tp]|--)[si-]\s+\S+\s+\S+\s.*?\bH:([A-Za-z0-9_-]{8}) (.*)$/.exec(line);
    if (m) rows.push({ type: m[1], handle: m[2], name: m[3] });
  }
  return rows;
}

const where = (handles: string[]) => (handles.length ? `H:${handles.at(-1)}` : "/");

/** Unterordner von `handles` – und ihre Namen merken */
async function subfolders(handles: string[]): Promise<{ rows: Row[]; folders: MegaFolder[] }> {
  const rows = await list(where(handles));
  const folders = rows.filter((r) => r.type === "d").map((r) => ({ id: [...handles, r.handle].join("/"), name: r.name }));
  for (const f of folders) st.names.set(f.id, f.name);
  return { rows, folders };
}

/** Ordner-ID prüfen und in Handles + Pfad (für die Anzeige) auflösen. fresh = Namen neu von Mega holen */
async function resolve(id: string | null, fresh = false): Promise<{ handles: string[]; path: MegaFolder[] }> {
  const handles = (id ?? "").split("/").filter(Boolean);
  if (handles.some((h) => !HANDLE.test(h))) throw new MegaError(NOT_FOUND);
  const trail: MegaFolder[] = [];
  for (let i = 0; i < handles.length; i++) {
    const chain = handles.slice(0, i + 1).join("/");
    let name = fresh ? undefined : st.names.get(chain);
    if (name === undefined) {
      const found = (await subfolders(handles.slice(0, i))).folders.find((f) => f.id === chain);
      // liegt dort (nicht mehr) – z. B. verschoben, gelöscht oder eine ID der früheren Anbindung
      if (!found) throw new MegaError(NOT_FOUND);
      name = found.name;
    }
    trail.push({ id: chain, name });
  }
  return { handles, path: trail };
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = st.lock.then(fn, fn);
  st.lock = next.catch(() => {});
  return next;
}

/** Ordner `raw` in `parentId` – gibt es ihn schon, wird der genommen */
async function mkdirIn(parentId: string | null, raw: string, fresh = false): Promise<MegaFolder> {
  const name = cleanMegaName(raw);
  if (!name) throw new MegaError("Name für den Ordner fehlt");
  if (mangled(name) || name.includes('"')) throw new MegaError("Name des Ordners: bitte ohne \" und nicht mit - oder ' am Anfang");
  const { handles } = await resolve(parentId, fresh);
  const find = async () => (await subfolders(handles)).folders.find((f) => f.name === name);
  const existing = await find();
  if (existing) return existing;
  const r = await withLock(async () => {
    if (!handles.length) return use("mkdir", [`/${name}`]);
    // MEGAcmd legt Ordner nur über einen Pfad an – deshalb erst per Handle in den Zielordner wechseln
    const cd = await use("cd", [where(handles)]);
    return cd.code === 0 ? use("mkdir", [name]) : cd;
  });
  const created = await find();
  if (created) return created;
  throw r.code === 0 ? new MegaError("Mega: Ordner konnte nicht angelegt werden") : await failure(r);
}

async function target(folder: MegaFolder): Promise<MegaTarget> {
  const handle = folder.id.split("/").at(-1) as string;
  const have = new Set((await list(`H:${handle}`)).filter((r) => r.type === "-").map((r) => r.name));
  return {
    has: (name) => have.has(name),
    async put(name, data, onBytes) {
      // der Name bei Mega ist der Name der Datei auf der Platte, und der muss heil durch die Kommandozeile
      if (!name || name === "." || name === ".." || /["\\/\u0000-\u001f\u007f]/.test(name)) throw new MegaError(`Dateiname „${name}“ enthält ein Zeichen, das Mega hier nicht annimmt (" \\ oder /)`);
      const size = Buffer.isBuffer(data) ? data.length : data.size;
      let local: string;
      let stage: string | null = null;
      if (!Buffer.isBuffer(data) && path.basename(data.path) === name && path.isAbsolute(data.path) && !/["\\]/.test(data.path)) local = data.path;
      else {
        stage = path.join(tmpRoot(), randomUUID());
        await fs.mkdir(stage, { recursive: true });
        local = path.join(stage, name);
        if (Buffer.isBuffer(data)) await fs.writeFile(local, data);
        else await fs.link(data.path, local).catch(() => fs.copyFile((data as { path: string }).path, local));
      }
      let counted = 0;
      const progress = (text: string) => {
        // „TRANSFERRING ||####....||(12/34 MB:  35.29 %)“
        const pct = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].at(-1)?.[1];
        if (pct === undefined) return;
        const now = Math.min(size, Math.floor((size * Number(pct)) / 100));
        if (now > counted) {
          onBytes?.(now - counted);
          counted = now;
        }
      };
      try {
        const r = await use("put", [local, `H:${handle}`], { onData: progress, stallMs: STALL_MS });
        if (r.code !== 0) throw await failure(r);
      } catch (err) {
        // was dieser Versuch schon als Fortschritt gemeldet hat, wieder abziehen
        if (counted) onBytes?.(-counted);
        throw err;
      } finally {
        if (stage) await fs.rm(stage, { recursive: true, force: true });
      }
      if (size > counted) onBytes?.(size - counted);
      have.add(name);
    },
    async link() {
      // -f: ohne Rückfrage (Mega fragt sonst beim allerersten Link nach den Urheberrechts-Bedingungen)
      const made = await use("export", ["-a", "-f", `H:${handle}`]);
      const fresh = made.code === 0 ? /Exported .*: (https:\/\/mega\.nz\/\S+)/.exec(made.out)?.[1] : undefined;
      if (fresh) return fresh;
      if (notLoggedIn(made)) throw await failure(made);
      // schon freigegeben: den vorhandenen Link nehmen. Aufgelistet wird alles Freigegebene darunter, der Ordner selbst zuletzt
      const shown = await use("export", [`H:${handle}`]);
      const existing = [...shown.out.matchAll(/folder link: (https:\/\/mega\.nz\/[^\s)]+)/g)].at(-1)?.[1];
      if (existing) return existing;
      throw made.code !== 0 && !/already exported/i.test(said(made)) ? await failure(made) : new MegaError("Mega: Link konnte nicht erzeugt werden");
    },
  };
}

function dropPending() {
  const p = st.pending;
  st.pending = null;
  p?.child.kill();
}

async function finishLogin(r: Result, email: string) {
  if (r.code !== 0 && /already logged in/i.test(said(r))) {
    // MEGAcmd war doch schon angemeldet (z. B. noch beim Starten, als nachgesehen wurde)
    if (emailOf(await run("whoami", [])) === email) return saveAccount(email);
    await run("logout", []).catch(() => {});
    throw new MegaError("MEGAcmd war noch mit einem anderen Konto angemeldet und wurde jetzt abgemeldet – bitte nochmal anmelden");
  }
  if (r.code !== 0) throw await failure(r, "login");
  st.names.clear();
  await saveAccount(email);
}

export const megaCmd: MegaBackend = {
  async status() {
    // Sitzung der früheren Anbindung (megajs) – wird nicht mehr gebraucht
    await fs.rm(config.dataPath("mega-session.json"), { force: true }).catch(() => {});
    const email = await readAccount();
    if (email && Date.now() - st.verifiedAt > VERIFY_MS) {
      // im Hintergrund nachsehen, ob MEGAcmd noch angemeldet ist – startet nebenbei dessen Hintergrunddienst,
      // dann sind die Ordner da, wenn das Mega-Fenster aufgeht
      st.verifiedAt = Date.now();
      run("whoami", [])
        // „Not logged in“ kurz nach einem Neustart heißt nur: MEGAcmd lädt das Konto noch (siehe resumed)
        .then(async (r) => (notLoggedIn(r) && !(await hasSession()) ? dropAccount() : undefined))
        .catch(() => {});
    }
    return { connected: !!email, email };
  },

  async login(rawEmail, password, rawCode) {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !password) throw new MegaError("E-Mail und Passwort eingeben");
    const code = (rawCode ?? "").replace(/\D/g, "");
    if (rawCode?.trim() && code.length !== 6) throw new MegaError("Der Zwei-Faktor-Code hat 6 Ziffern");
    if (mangled(email) || /\s/.test(email)) throw new MegaError("Diese E-Mail-Adresse kann MEGAcmd nicht entgegennehmen");
    if (mangled(password))
      throw new MegaError("Dieses Passwort kann MEGAcmd nicht entgegennehmen (\" zusammen mit einem Leerzeichen, oder \" ' - am Anfang). Bitte bei Mega ein Passwort ohne diese Stellen setzen.");

    const key = createHash("sha256").update(`${email}\n${password}`).digest("hex");
    const waiting = st.pending;
    if (waiting && waiting.key === key && code) {
      // MEGAcmd wartet noch auf den Code – nachreichen statt ein zweites Mal anmelden
      st.pending = null;
      waiting.child.stdin.write(`${code}\n`);
      return finishLogin(await waiting.done, email);
    }
    dropPending();

    // Ist MEGAcmd mit dem Konto schon angemeldet, braucht es keinen neuen Login bei Mega
    let who = await run("whoami", []);
    if (notLoggedIn(who) && (await hasSession())) {
      // MEGAcmd nimmt gerade eine gespeicherte Sitzung wieder auf – abwarten statt dazwischen neu anzumelden.
      // Kommt sie nicht zustande, räumt das Abmelden unten sie weg.
      if (await resumed().catch(() => false)) who = await run("whoami", []);
      else await run("logout", []).catch(() => {});
    }
    const loggedInAs = emailOf(who);
    if (loggedInAs === email) return saveAccount(email);
    if (loggedInAs) await run("logout", []);
    await dropAccount();

    let asked!: () => void;
    const prompt = new Promise<"prompt">((resolve) => (asked = () => resolve("prompt")));
    let seen = "";
    const proc = start("login", [...(code ? [`--auth-code=${code}`] : []), email, password], {
      timeoutMs: LOGIN_MS,
      keepStdin: true,
      onData: (text) => {
        seen += text;
        if (/Enter the code generated by your authentication app/i.test(seen)) asked();
      },
    });
    const first = await Promise.race([proc.done, prompt]);
    if (first === "prompt") {
      st.pending = { key, child: proc.child, done: proc.done };
      proc.done
        .catch(() => {})
        .finally(() => {
          if (st.pending?.child === proc.child) st.pending = null;
        });
      throw new MegaError(NEED_CODE);
    }
    return finishLogin(first, email);
  },

  async logout() {
    dropPending();
    // Sitzung auch bei Mega beenden; klappt das nicht, wird sie hier trotzdem vergessen
    await run("logout", []).catch(() => {});
    await dropAccount();
  },

  async folders(id, fresh) {
    const { handles, path: trail } = await resolve(id, fresh);
    const { folders } = await subfolders(handles).catch((err) => {
      // der gemerkte Weg stimmt nicht mehr
      st.names.clear();
      throw err;
    });
    return {
      path: [{ id: "", name: "Cloud" }, ...trail],
      folders: folders.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true })),
    };
  },

  mkdir: (parentId, raw) => mkdirIn(parentId, raw),

  async open(parentId, name) {
    if (!st.tmpCleaned) {
      // Reste eines abgebrochenen Laufs
      st.tmpCleaned = true;
      await fs.rm(tmpRoot(), { recursive: true, force: true });
    }
    // den Weg zum Zielordner frisch prüfen – nicht in einen Ordner hochladen, der inzwischen verschoben oder gelöscht ist
    return target(await mkdirIn(parentId, name, true));
  },
};
