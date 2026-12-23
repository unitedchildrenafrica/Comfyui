// Nachbau der MEGAcmd-Befehle (mega-login, mega-ls, …) für die Tests von lib/server/megaCmd.ts.
// Ausgaben und das Zerlegen der Kommandozeile folgen dem Quellcode von MEGAcmd 2.8.1:
// der echte Client hängt alle Argumente zu EINER Zeile zusammen (Anführungszeichen nur bei Leerzeichen),
// der Server zerlegt sie wieder – Namen mit Sonderzeichen kommen deshalb nicht immer heil an.
// Zustand: $HOME/.megaCmd/stub/ (eine Datei pro Ordner/Datei, damit parallele Aufrufe sich nicht stören).
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(process.env.HOME, ".megaCmd", "stub");
const nodesDir = path.join(dir, "nodes");
fs.mkdirSync(nodesDir, { recursive: true });
const ROOT = "ROOT0000";

/** megacmdclient.cpp parseArgs: Argumente zu einer Zeile */
const join = (args) => args.map((a) => (a.includes(" ") || !a.length ? `"${a}"` : a)).join(" ");

/** megacmdcommonutils.cpp getlistOfWords */
function split(line) {
  const out = [];
  const n = line.length;
  let i = 0;
  for (;;) {
    while (i < n && line.charCodeAt(i) <= 32) i++;
    if (i >= n) break;
    if (line[i] === '"' || line[i] === "'") {
      const q = line[i];
      i++;
      let w = i;
      let cur = "";
      for (;;) {
        if (i >= n || line[i] === q || line[i] === "\\") {
          cur += line.slice(w, i);
          if (i >= n) break;
          const c = line[i];
          i++;
          if (c === q) break;
          w = i - 1;
        } else i++;
      }
      out.push(cur);
    } else {
      const w = i;
      let prev = i;
      while (i < n && !(line[i] === " " && line[prev] !== "\\")) {
        if (line[i] === '"' && i + 1 < n) {
          do i++;
          while (line[i] !== '"' && i + 1 < n);
        }
        prev = i;
        i++;
      }
      out.push(line.slice(w, i));
    }
  }
  return out;
}

const stamp = () => new Date().toISOString().replace("T", "_").replace(/:/g, "-").replace("Z", "000");
const say = (s) => process.stdout.write(`${s}\n`);
function fail(code, msg) {
  process.stderr.write(`[${stamp()} cmd ERR  ${msg}]\n`);
  process.exit(code);
}

const read = (file) => {
  try {
    return fs.readFileSync(path.join(dir, file), "utf8");
  } catch {
    return "";
  }
};
const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const session = () => read("session").trim();
const node = (h) => {
  if (h === ROOT) return { h: ROOT, parent: null, name: "", type: "r" };
  try {
    return JSON.parse(fs.readFileSync(path.join(nodesDir, `${h}.json`), "utf8"));
  } catch {
    return null;
  }
};
// erst fertig schreiben, dann umbenennen – parallele Aufrufe lesen sonst eine halb geschriebene Datei
const save = (n) => {
  const tmp = path.join(dir, `tmp-${process.pid}-${n.h}`);
  fs.writeFileSync(tmp, JSON.stringify(n));
  fs.renameSync(tmp, path.join(nodesDir, `${n.h}.json`));
};
const all = () => fs.readdirSync(nodesDir).map((f) => JSON.parse(fs.readFileSync(path.join(nodesDir, f), "utf8")));
const children = (h) => all().filter((n) => n.parent === h).sort((a, b) => a.seq - b.seq);
const newHandle = () => Array.from({ length: 8 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[Math.floor(Math.random() * 64)]).join("");
const pathOf = (n) => {
  const parts = [];
  for (let p = n; p && p.h !== ROOT; p = node(p.parent)) parts.unshift(p.name);
  return `/${parts.join("/")}`;
};
/** MegaCmdExecuter::nodebypath – so weit die App es braucht */
function byPath(p) {
  if (p.startsWith("H:")) return node(p.slice(2));
  let cur = p.startsWith("/") ? node(ROOT) : node(read("cwd") || ROOT);
  for (const part of p.split("/").filter(Boolean)) {
    cur = cur && children(cur.h).find((c) => c.name === part);
    if (!cur) return null;
  }
  return cur;
}
const link = (n) => `https://mega.nz/folder/${n.pub}#KEY${n.h}`;

const [cmd, ...raw] = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), `${JSON.stringify([cmd, ...raw])}\n`);
const local = (a) => (cmd === "put" ? path.resolve(a) : a);
const realArgs = raw.filter((a) => a.length && !a.startsWith("-"));
const line = join([cmd, ...raw.map((a, i) => (a.length && !a.startsWith("-") && (a === realArgs[0] || raw.indexOf(realArgs.at(-1)) > i) ? local(a) : a))]);
const words = split(line);
const flags = words.filter((w, i) => i > 0 && w.startsWith("-"));
const args = words.filter((w, i) => i > 0 && !w.startsWith("-"));
const opt = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);

// Wie das echte MEGAcmd: die Sitzung liegt in ~/.megaCmd/session, nach dem Abmelden ist die Datei leer
const realSession = path.join(process.env.HOME, ".megaCmd", "session");

function needLogin() {
  if (!session()) fail(57, "Not logged in.");
  // „resuming“ = so viele Befehle melden noch „Not logged in“, weil das Konto nach einem Neustart erst lädt
  const left = Number(read("resuming")) || 0;
  if (left > 0) {
    write("resuming", String(left - 1));
    fail(57, "Not logged in.");
  }
}

async function main() {
  switch (cmd) {
    case "whoami":
      needLogin();
      return say(`Account e-mail: ${session()}`);

    case "login": {
      if (session()) fail(54, "Already logged in. Please log out first.");
      const [email, password] = args;
      if (!email || !password) fail(51, "Extra args required in non-interactive mode. Usage: login …");
      // Konten: Passwort „richtig“ bzw. das in STUB_PASSWORD; E-Mails mit „2fa“ verlangen den Code 123456
      if (password !== (process.env.STUB_PASSWORD || "richtig")) fail(9, "Login failed: invalid email or password");
      if (email.includes("2fa")) {
        let code = opt("auth-code");
        if (code === undefined) {
          process.stdout.write("Enter the code generated by your authentication app:  ");
          code = await new Promise((resolve) => {
            let buf = "";
            process.stdin.on("data", (d) => {
              buf += d;
              if (buf.includes("\n")) resolve(buf.split("\n")[0]);
            });
            process.stdin.on("end", () => resolve(buf));
          });
        }
        if (code !== "123456") fail(5, "Login failed: incorrect authentication");
      }
      write("session", email);
      fs.writeFileSync(realSession, "SESSION-" + email);
      process.stderr.write("Fetching nodes ||########################################||(1/1 MB: 100.00 %) \n");
      return;
    }

    case "logout":
      say("Logging out...");
      fs.rmSync(path.join(dir, "session"), { force: true });
      fs.rmSync(path.join(dir, "resuming"), { force: true });
      fs.writeFileSync(realSession, "");
      return;

    case "ls": {
      needLogin();
      const n = byPath(args[0] ?? "");
      if (!n) fail(53, `Couldn't find ${args[0]}`);
      say("FLAGS VERS    SIZE              DATE       HANDLE NAME");
      for (const c of children(n.h)) {
        const f = `${c.type}${c.pub ? "ep" : "--"}-`;
        const vers = (c.type === "-" ? "1" : "-").padStart(4);
        const size = (c.type === "-" ? String(c.size) : "-").padStart(12);
        say(`${f} ${vers} ${size} 2026-12-21T10:00:00 H:${c.h} ${c.name}`);
      }
      return;
    }

    case "cd": {
      needLogin();
      const n = byPath(args[0] ?? "/");
      if (!n || n.type === "-") fail(53, `${args[0]}: No such file or directory`);
      write("cwd", n.h);
      return;
    }

    case "mkdir": {
      needLogin();
      if (!args.length) fail(51, "      mkdir [-p] remotepath");
      const p = args[0];
      const parent = p.startsWith("/") ? node(ROOT) : node(read("cwd") || ROOT);
      const name = p.replace(/^\//, "");
      if (name.includes("/")) fail(51, "Use -p to create folders recursively");
      if (children(parent.h).some((c) => c.name === name)) fail(58, `Folder already exists: ${name}`);
      save({ h: newHandle(), parent: parent.h, name, type: "d", seq: Date.now() + Math.random() });
      return;
    }

    case "put": {
      needLogin();
      if (args.length < 2) fail(51, "      put [-c] [-q] localfile [localfile2 ...] [dstremotepath]");
      const dst = byPath(args.at(-1));
      if (!dst) fail(53, `Couldn't find destination folder: ${args.at(-1)}. Use -c to create folder structure`);
      for (const file of args.slice(0, -1)) {
        if (!fs.existsSync(file)) fail(53, `Could not find local path: ${file}`);
        const name = path.basename(file);
        if (process.env.STUB_PUT_DELAY) await new Promise((r) => setTimeout(r, Number(process.env.STUB_PUT_DELAY)));
        if (name.startsWith("voll")) fail(1, "Failed to upload file: Reached storage quota. You can change your account plan to increase your quota limit. See \"help --upgrade\" for further details.");
        const size = fs.statSync(file).size;
        process.stderr.write(`TRANSFERRING ||####################....................||(${size >> 1}/${size} MB:  50.00 %) \r`);
        if (name.startsWith("kaputt")) fail(1, "Failed to upload file: Internal error");
        // gleicher Name im Ordner = neue Version der Datei (die App verhindert das vorher über has())
        const old = children(dst.h).find((c) => c.name === name);
        save({ h: old?.h ?? newHandle(), parent: dst.h, name, type: "-", size, data: fs.readFileSync(file, "utf8"), versions: (old?.versions ?? 0) + 1, seq: old?.seq ?? Date.now() + Math.random() });
        process.stderr.write(`TRANSFERRING ||########################################||(${size}/${size} MB: 100.00 %) \n`);
        say(`Upload finished: ${file}`);
      }
      return;
    }

    case "export": {
      needLogin();
      const n = byPath(args[0] ?? "");
      if (!n) fail(53, `Nodes not found: ${args[0]}`);
      if (flags.includes("-a")) {
        if (n.pub) fail(12, `<${args[0]}> is already exported. Use -d to delete it if you want to change its parameters. Note: the new link may differ`);
        if (!flags.includes("-f")) fail(1, "MEGA respects the copyrights of others … Do you accept these terms? (Yes/No): ");
        n.pub = `PUB${newHandle()}`;
        save(n);
        return say(`Exported ${pathOf(n)}: ${link(n)}`);
      }
      // wie processTree: erst alles darunter, zuletzt der Ordner selbst
      const below = (h) => children(h).flatMap((c) => [...below(c.h), c]);
      const exported = [...below(n.h), n].filter((c) => c.pub);
      if (!exported.length) {
        say(`${args[0]} is not exported. Use -a to export it`);
        process.exit(53);
      }
      for (const c of exported) say(`${pathOf(c)} (folder, shared as exported permanent folder link: ${link(c)})`);
      return;
    }

    default:
      fail(51, `Command not found: ${cmd}`);
  }
}

main().then(() => process.exit(0));
