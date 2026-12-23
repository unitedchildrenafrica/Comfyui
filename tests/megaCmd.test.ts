import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MegaBackend } from "@/lib/server/megaBackend";

// Die Anbindung an MEGAcmd gegen nachgebaute Befehle (tests/helpers/megaCmdStub.cjs).

const root = mkdtempSync(path.join(tmpdir(), "megacmd-"));
const data = path.join(root, "data");
const bin = path.join(root, "bin");
const stubState = path.join(data, "megacmd-home", ".megaCmd", "stub");
let mega: MegaBackend;

/** Was die App an MEGAcmd geschickt hat: [Befehl, …Argumente] */
const calls = (): string[][] => {
  try {
    return readFileSync(path.join(stubState, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
  } catch {
    return [];
  }
};
const clearCalls = () => rmSync(path.join(stubState, "calls.log"), { force: true });
/** Alle Dateien unterhalb von dir als ein Text */
const everything = (dir: string): string =>
  readdirSync(dir, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? everything(path.join(dir, e.name)) : statSync(path.join(dir, e.name)).isFile() ? readFileSync(path.join(dir, e.name), "utf8") : ""))
    .join("\n");
/** Was der nachgebaute Mega-Ordner mit diesem Handle enthält */
const stored = (handle: string) =>
  readdirSync(path.join(stubState, "nodes"))
    .map((f) => JSON.parse(readFileSync(path.join(stubState, "nodes", f), "utf8")) as { parent: string; name: string; data?: string; versions?: number })
    .filter((n) => n.parent === handle);
const last = (id: string) => id.split("/").at(-1) as string;

beforeAll(async () => {
  process.env.DATA_DIR = data;
  delete process.env.MEGA_FAKE_DIR;
  mkdirSync(bin, { recursive: true });
  const stub = path.resolve(import.meta.dirname, "helpers/megaCmdStub.cjs");
  writeFileSync(path.join(bin, "mega-exec"), `#!/usr/bin/env node\nrequire(${JSON.stringify(stub)});\n`);
  chmodSync(path.join(bin, "mega-exec"), 0o755);
  process.env.MEGA_CMD_DIR = bin;
  mega = (await import("@/lib/server/megaCmd")).megaCmd;
});
afterAll(() => {
  delete process.env.MEGA_CMD_DIR;
  delete process.env.STUB_PASSWORD;
  delete process.env.STUB_PUT_DELAY;
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => clearCalls());

describe("Mega über MEGAcmd", () => {
  it("ist MEGAcmd nicht installiert: nicht verbunden, Anmelden sagt, was zu tun ist", async () => {
    process.env.MEGA_CMD_DIR = path.join(root, "gibts-nicht");
    try {
      expect(await mega.status()).toEqual({ connected: false, email: null });
      await expect(mega.login("a@b.de", "richtig")).rejects.toThrow(/MEGAcmd.*nicht installiert.*setup-server\.sh/);
    } finally {
      process.env.MEGA_CMD_DIR = bin;
    }
  });

  it("Anmelden: falsches Passwort, dann richtig – gespeichert wird nur die E-Mail, nie das Passwort", async () => {
    expect(await mega.status()).toEqual({ connected: false, email: null });
    await expect(mega.folders(null)).rejects.toThrow(/angemeldet/);
    await expect(mega.login("", "richtig")).rejects.toThrow(/E-Mail und Passwort/);
    await expect(mega.login("a@b.de", "falsch")).rejects.toThrow(/Passwort falsch/);
    expect((await mega.status()).connected).toBe(false);

    process.env.STUB_PASSWORD = "Geh3im mit Leerzeichen";
    await mega.login(" A@B.de ", "Geh3im mit Leerzeichen");
    delete process.env.STUB_PASSWORD;
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });
    rmSync(path.join(stubState, "calls.log"));
    expect(everything(data)).not.toContain("Geh3im");
  });

  it("ist MEGAcmd schon mit dem Konto angemeldet, geht kein zweiter Login an Mega", async () => {
    rmSync(path.join(data, "mega-account.json"));
    expect((await mega.status()).connected).toBe(false);
    await mega.login("a@b.de", "egal-wird-nicht-gebraucht");
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });
    expect(calls().map((c) => c[0])).toContain("whoami");
    expect(calls().filter((c) => c[0] === "login")).toEqual([]);
  });

  it("Passwörter, die MEGAcmd verstümmeln würde, gehen gar nicht erst raus", async () => {
    await mega.logout();
    clearCalls();
    for (const bad of ['mit "Anführung und Leerzeichen', '"vorn', "'vorn", "-vorn", "zwei\nzeilen"]) {
      await expect(mega.login("a@b.de", bad), bad).rejects.toThrow(/Passwort.*MEGAcmd/);
    }
    expect(calls().filter((c) => c[0] === "login")).toEqual([]);
    // Anführungszeichen ohne Leerzeichen kommen heil an
    process.env.STUB_PASSWORD = 'p"w\\x';
    await mega.login("a@b.de", 'p"w\\x');
    delete process.env.STUB_PASSWORD;
    expect((await mega.status()).connected).toBe(true);
    await mega.logout();
    expect(await mega.status()).toEqual({ connected: false, email: null });
  });

  it("Zwei-Faktor: Code gleich mitgeben, falscher Code, und Code nachreichen ohne zweiten Login", async () => {
    await expect(mega.login("2fa@b.de", "richtig", "12345")).rejects.toThrow(/6 Ziffern/);
    await expect(mega.login("2fa@b.de", "richtig", "000000")).rejects.toThrow(/Code falsch/);
    expect((await mega.status()).connected).toBe(false);

    // ohne Code: MEGAcmd fragt nach – der wartende Login bekommt den Code beim zweiten Aufruf
    clearCalls();
    await expect(mega.login("2fa@b.de", "richtig")).rejects.toThrow(/Zwei-Faktor.*Code/);
    await mega.login("2fa@b.de", "richtig", "123456");
    expect(await mega.status()).toEqual({ connected: true, email: "2fa@b.de" });
    expect(calls().filter((c) => c[0] === "login")).toHaveLength(1);
    await mega.logout();

    await mega.login("2fa@b.de", "richtig", "123 456");
    expect((await mega.status()).connected).toBe(true);
    await mega.logout();
    await mega.login("a@b.de", "richtig");
  });

  it("Ordner anlegen und durchklicken – Dateien tauchen nicht als Ordner auf", async () => {
    expect(await mega.folders(null)).toEqual({ path: [{ id: "", name: "Cloud" }], folders: [] });
    const customs = await mega.mkdir(null, "Customs");
    const monat = await mega.mkdir(customs.id, "2026-12 Dezember");
    await mega.mkdir(null, "Anderes");
    await mega.mkdir(null, "anfang 10");
    await mega.mkdir(null, "anfang 9");
    expect(customs.id).toMatch(/^[\w-]{8}$/);
    expect(monat).toEqual({ id: `${customs.id}/${last(monat.id)}`, name: "2026-12 Dezember" });

    const top = await mega.folders(null);
    expect(top.folders.map((f) => f.name)).toEqual(["Anderes", "anfang 9", "anfang 10", "Customs"]);
    expect(await mega.folders(customs.id)).toEqual({ path: [{ id: "", name: "Cloud" }, customs], folders: [monat] });
    expect(await mega.folders(monat.id, true)).toEqual({ path: [{ id: "", name: "Cloud" }, customs, monat], folders: [] });

    // schon vorhanden → derselbe Ordner, kein zweiter
    expect(await mega.mkdir(customs.id, "2026-12 Dezember")).toEqual(monat);
    expect((await mega.folders(customs.id)).folders).toHaveLength(1);

    await expect(mega.folders("gibtsnich")).rejects.toThrow(/nicht gefunden/);
    await expect(mega.folders("../etc")).rejects.toThrow(/nicht gefunden/);
    // ein Ordner, der nicht dort liegt, wo die ID es sagt
    await expect(mega.folders(`${last(monat.id)}`)).rejects.toThrow(/nicht gefunden/);
  });

  it("Ordnernamen, die MEGAcmd verstümmeln würde, werden abgelehnt statt falsch angelegt", async () => {
    clearCalls();
    for (const bad of ['Set "neu"', "-rf", "'Zitat", ""]) await expect(mega.mkdir(null, bad), bad).rejects.toThrow(/Name/);
    expect(calls().filter((c) => c[0] === "mkdir")).toEqual([]);
    const ok = await mega.mkdir(null, "It's (fertig) & 100% – ü");
    expect((await mega.folders(null)).folders).toContainEqual(ok);
    expect(ok.name).toBe("It's (fertig) & 100% – ü");
  });

  it("Hochladen: Dateien und Wasserzeichen-Daten landen im Ordner, Fortschritt stimmt, Link bleibt derselbe", async () => {
    const src = path.join(root, "set");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "bild 1.png"), "eins");
    writeFileSync(path.join(src, "clip.mp4"), "videovideo");

    const customs = (await mega.folders(null)).folders.find((f) => f.name === "Customs") as { id: string };
    const target = await mega.open(customs.id, "custom ahri");
    const folder = (await mega.folders(customs.id)).folders.find((f) => f.name === "custom ahri") as { id: string };
    expect(target.has("bild 1.png")).toBe(false);

    let bytes = 0;
    const steps: number[] = [];
    const onBytes = (n: number) => {
      bytes += n;
      steps.push(n);
    };
    await target.put("bild 1.png", { path: path.join(src, "bild 1.png"), size: 4 }, onBytes);
    await target.put("clip.mp4", { path: path.join(src, "clip.mp4"), size: 10 }, onBytes);
    // Wasserzeichen: Daten aus dem Speicher, unter dem Namen des Originals
    await target.put("bild 2.png", Buffer.from("zwei mit wz"), onBytes);
    // anderer Name als die Datei auf der Platte
    await target.put("umbenannt.png", { path: path.join(src, "bild 1.png"), size: 4 }, onBytes);
    expect(bytes).toBe(4 + 10 + 11 + 4);
    expect(steps.length).toBeGreaterThan(4);
    expect(steps.every((n) => n >= 0)).toBe(true);

    expect(target.has("bild 1.png")).toBe(true);
    expect(target.has("fehlt.png")).toBe(false);
    const files = stored(last(folder.id));
    expect(files.map((f) => `${f.name}=${f.data}`).sort()).toEqual(["bild 1.png=eins", "bild 2.png=zwei mit wz", "clip.mp4=videovideo", "umbenannt.png=eins"]);
    expect(files.every((f) => f.versions === 1)).toBe(true);
    // nichts Zwischengespeichertes bleibt liegen
    expect(existsSync(path.join(data, "megacmd-tmp")) ? readdirSync(path.join(data, "megacmd-tmp")) : []).toEqual([]);

    const link = await target.link();
    expect(link).toMatch(/^https:\/\/mega\.nz\/folder\/PUB[\w-]{8}#KEY[\w-]{8}$/);
    expect(await target.link()).toBe(link);

    // derselbe Ordner nochmal geöffnet: kennt, was schon oben ist, und denselben Link
    const again = await mega.open(customs.id, "custom ahri");
    expect(again.has("clip.mp4")).toBe(true);
    expect(await again.link()).toBe(link);
    expect((await mega.folders(customs.id)).folders.filter((f) => f.name === "custom ahri")).toHaveLength(1);
  });

  it("Fehler beim Hochladen: Fortschritt wird zurückgenommen, voller Speicher bricht alles ab", async () => {
    const src = path.join(root, "set2");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "kaputt.png"), "12345678");
    writeFileSync(path.join(src, "voll.png"), "12345678");
    const target = await mega.open(null, "fehler");
    let bytes = 0;
    const kaputt = await target.put("kaputt.png", { path: path.join(src, "kaputt.png"), size: 8 }, (n) => (bytes += n)).catch((e) => e);
    expect(kaputt.message).toMatch(/Internal error/);
    expect(kaputt.fatal).toBe(false);
    expect(bytes).toBe(0);
    expect(target.has("kaputt.png")).toBe(false);
    const voll = await target.put("voll.png", { path: path.join(src, "voll.png"), size: 8 }).catch((e) => e);
    expect(voll.message).toMatch(/Speicher ist voll/);
    expect(voll.fatal).toBe(true);
    // Namen, die nicht heil durch die Kommandozeile kämen
    await expect(target.put('a"b.png', Buffer.from("x"))).rejects.toThrow(/Dateiname/);
    await expect(target.put("unter/ordner.png", Buffer.from("x"))).rejects.toThrow(/Dateiname/);
  });

  it("acht Dateien gleichzeitig", async () => {
    process.env.STUB_PUT_DELAY = "150";
    const target = await mega.open(null, "parallel");
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 8 }, (_, i) => target.put(`bild_${i}.png`, Buffer.from(`inhalt ${i}`))));
    delete process.env.STUB_PUT_DELAY;
    expect(Date.now() - t0).toBeLessThan(8 * 150);
    const folder = (await mega.folders(null)).folders.find((f) => f.name === "parallel") as { id: string };
    expect(stored(folder.id).map((f) => `${f.name}=${f.data}`).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `bild_${i}.png=inhalt ${i}`));
  });

  it("nach einem Neustart lädt MEGAcmd das Konto noch: Upload wartet, statt mit „abgemeldet“ abzubrechen", async () => {
    process.env.MEGA_RESUME_POLL_MS = "20";
    const src = path.join(root, "set3");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "a.png"), "aaaa");
    // die nächsten fünf Befehle melden „Not logged in“, obwohl MEGAcmd seine Sitzung noch hat
    writeFileSync(path.join(stubState, "resuming"), "5");
    const target = await mega.open(null, "nach neustart");
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });

    // auch mitten im Set (MEGAcmd allein neu gestartet): vier Dateien gleichzeitig warten gemeinsam
    writeFileSync(path.join(stubState, "resuming"), "6");
    clearCalls();
    await Promise.all(["a.png", "b.png", "c.png", "d.png"].map((n) => target.put(n, { path: path.join(src, "a.png"), size: 4 })));
    const folder = (await mega.folders(null)).folders.find((f) => f.name === "nach neustart") as { id: string };
    expect(stored(folder.id).map((f) => f.name).sort()).toEqual(["a.png", "b.png", "c.png", "d.png"]);
    expect(await target.link()).toMatch(/^https:\/\/mega\.nz\/folder\//);

    // der Status-Abgleich im Hintergrund meldet in dieser Zeit nicht ab
    writeFileSync(path.join(stubState, "resuming"), "1");
    const real = Date.now;
    Date.now = () => real() + 10 * 60_000;
    try {
      await mega.status();
    } finally {
      Date.now = real;
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });

    // erneutes Anmelden in dieser Zeit: abwarten statt MEGAcmd ab- und wieder anzumelden
    writeFileSync(path.join(stubState, "resuming"), "2");
    clearCalls();
    await mega.login("a@b.de", "wird-nicht-gebraucht");
    expect(calls().filter((c) => c[0] === "login" || c[0] === "logout")).toEqual([]);
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });
    delete process.env.MEGA_RESUME_POLL_MS;
  });

  it("Sitzung bei Mega beendet (z. B. Passwort geändert): klare Meldung, Status zeigt abgemeldet", async () => {
    rmSync(path.join(stubState, "session"));
    // wie das echte MEGAcmd: lehnt Mega die Sitzung ab, leert es seine Sitzungsdatei
    writeFileSync(path.join(data, "megacmd-home", ".megaCmd", "session"), "");
    const err = await mega.folders(null).catch((e) => e);
    expect(err.message).toMatch(/neu anmelden/);
    expect(err.fatal).toBe(true);
    expect(await mega.status()).toEqual({ connected: false, email: null });
  });

  it("die alte Sitzungsdatei der früheren Anbindung wird entfernt", async () => {
    writeFileSync(path.join(data, "mega-session.json"), '{"session":"alt"}');
    await mega.status();
    expect(existsSync(path.join(data, "mega-session.json"))).toBe(false);
  });
});
