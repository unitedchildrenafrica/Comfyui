import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { cleanMegaName } from "../mega";
import { type MegaBackend, MegaError } from "./megaBackend";

// Mega-Ersatz für Tests und lokale Entwicklung (nur mit MEGA_FAKE_DIR): Ordner und Dateien liegen
// einfach auf der Platte. Anmeldung: Passwort „test“; Passwort „2fa“ verlangt den Code 123456.
// MEGA_FAKE_DELAY_MS bremst jede Datei, damit man den Fortschritt sieht.

export function fakeMega(root: string): MegaBackend {
  const session = path.join(root, ".session.json");
  const cloud = path.join(root, "cloud");

  const dirOf = (id: string | null) => {
    const parts = (id ?? "").split("/").filter(Boolean);
    if (parts.some((p) => p === "." || p === ".." || cleanMegaName(p) !== p)) throw new MegaError("Ordner nicht gefunden");
    return path.join(cloud, ...parts);
  };
  const email = async () => {
    try {
      return String((JSON.parse(await fs.readFile(session, "utf8")) as { email?: unknown }).email ?? "") || null;
    } catch {
      return null;
    }
  };
  const need = async () => {
    if (!(await email())) throw new MegaError("Nicht bei Mega angemeldet", true);
  };
  const subfolders = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => {
      throw new MegaError("Ordner nicht gefunden");
    });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
  };

  return {
    async status() {
      const e = await email();
      return { connected: !!e, email: e };
    },
    async login(mail, password, code) {
      if (password === "2fa") {
        if (!code) throw new MegaError("Dieses Konto hat die Zwei-Faktor-Anmeldung an – bitte den 6-stelligen Code eingeben");
        if (code !== "123456") throw new MegaError("Zwei-Faktor-Code falsch oder abgelaufen");
      } else if (password !== "test") throw new MegaError("E-Mail oder Passwort falsch");
      await fs.mkdir(cloud, { recursive: true });
      await fs.writeFile(session, JSON.stringify({ email: mail.trim().toLowerCase() }), { mode: 0o600 });
    },
    async logout() {
      await fs.rm(session, { force: true });
    },
    async folders(id) {
      await need();
      const parts = (id ?? "").split("/").filter(Boolean);
      const names = await subfolders(dirOf(id));
      return {
        path: [{ id: "", name: "Cloud" }, ...parts.map((name, i) => ({ id: parts.slice(0, i + 1).join("/"), name }))],
        folders: names.map((name) => ({ id: [...parts, name].join("/"), name })),
      };
    },
    async mkdir(parentId, raw) {
      await need();
      const name = cleanMegaName(raw);
      if (!name) throw new MegaError("Name für den Ordner fehlt");
      await subfolders(dirOf(parentId));
      await fs.mkdir(path.join(dirOf(parentId), name), { recursive: true });
      return { id: [...(parentId ?? "").split("/").filter(Boolean), name].join("/"), name };
    },
    async open(parentId, name) {
      const folder = await this.mkdir(parentId, name);
      const dir = dirOf(folder.id);
      return {
        has: (file) => existsSync(path.join(dir, file)),
        async put(file, data, onBytes) {
          const delay = Number(process.env.MEGA_FAKE_DELAY_MS) || 0;
          if (delay) await new Promise((r) => setTimeout(r, delay));
          if (Buffer.isBuffer(data)) await fs.writeFile(path.join(dir, file), data);
          else await fs.copyFile(data.path, path.join(dir, file));
          onBytes?.(Buffer.isBuffer(data) ? data.length : data.size);
        },
        link: async () => `https://mega.nz/folder/FAKE${Buffer.from(folder.id).toString("base64url").slice(0, 8)}#fakekey`,
      };
    },
  };
}
