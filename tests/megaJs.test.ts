import { createRequire } from "node:module";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Die echte megajs-Anbindung gegen einen nachgebauten Mega-Server (mega-mock): Anmelden, Ordner,
// Upload, Freigabe-Link, Sitzung wiederverwenden. Echtes Mega braucht ein Konto und läuft hier nicht.
const require = createRequire(import.meta.url);
const root = mkdtempSync(path.join(tmpdir(), "megajs-"));
let server: Server;
let mega: typeof import("@/lib/server/megaJs").megaJs;
/** Wie oft der komplette Dateibaum des Kontos von Mega geholt wurde (Befehl „f“) – das ist der teure Teil */
let treeLoads = 0;
const realFetch = globalThis.fetch;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
};

beforeAll(async () => {
  mkdirSync(path.join(root, "mock"), { recursive: true });
  server = require("mega-mock")({ dataFolder: path.join(root, "mock") });
  for (const [user, data] of Object.entries(require("mega-mock/cli/preloaded-users.json"))) (server as unknown as { state: { loginData: Map<string, unknown> } }).state.loginData.set(user, data);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  process.env.MEGA_GATEWAY = `http://127.0.0.1:${port}/`;
  process.env.DATA_DIR = path.join(root, "data");
  globalThis.fetch = ((url: never, opts?: RequestInit) => {
    if (typeof opts?.body === "string" && opts.body.includes('"a":"f"')) treeLoads++;
    return realFetch(url, opts);
  }) as typeof fetch;
  mega = (await import("@/lib/server/megaJs")).megaJs;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.MEGA_GATEWAY;
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
});

describe("megajs-Anbindung (gegen mega-mock)", () => {
  it("ohne Sitzung: nicht verbunden, Ordner werden abgelehnt", async () => {
    expect(await mega.status()).toEqual({ connected: false, email: null });
    await expect(mega.folders(null)).rejects.toThrow(/Nicht bei Mega angemeldet/);
  });

  it("falsches Passwort → verständliche Meldung, nichts gespeichert", async () => {
    await expect(mega.login("mock@test", "falsch")).rejects.toThrow(/E-Mail oder Passwort falsch/);
    expect((await mega.status()).connected).toBe(false);
  });

  it("Anmelden speichert nur die Sitzung – kein Passwort, Datei nur für den Besitzer lesbar", async () => {
    await mega.login(" Mock@Test ", "mock");
    expect(await mega.status()).toEqual({ connected: true, email: "mock@test" });
    const file = path.join(root, "data", "mega-session.json");
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain("password");
    expect(Object.keys(JSON.parse(raw).session).sort()).toEqual(["key", "name", "sid", "user"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("Ordner anlegen und durchklicken", async () => {
    expect(await mega.folders(null, true)).toEqual({ path: [{ id: "", name: "Cloud" }], folders: [] });
    const customs = await mega.mkdir(null, "Customs");
    expect(customs.name).toBe("Customs");
    const month = await mega.mkdir(customs.id, "2026-12");
    // derselbe Name nochmal → derselbe Ordner, kein zweiter
    expect((await mega.mkdir(null, "Customs")).id).toBe(customs.id);
    expect((await mega.folders(null)).folders).toEqual([customs]);
    expect(await mega.folders(month.id)).toEqual({ path: [{ id: "", name: "Cloud" }, customs, month], folders: [] });
    await expect(mega.folders("gibtsnicht")).rejects.toThrow(/nicht gefunden/);
  });

  it("Set hochladen: Datei von der Platte, Puffer und Bild; danach Freigabe-Link", async () => {
    const customs = (await mega.folders(null)).folders[0];
    const clip = path.join(root, "clip.mp4");
    writeFileSync(clip, Buffer.alloc(300_000, 7));
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 64, height: 96, channels: 3, background: "#7c5cff" } }).png().toBuffer();

    const t = await mega.open(customs.id, "Ahri – Halloween");
    expect(t.has("clip.mp4")).toBe(false);
    let bytes = 0;
    await t.put("clip.mp4", { path: clip, size: 300_000 }, (n) => (bytes += n));
    expect(bytes).toBe(300_000);
    await t.put("bild.png", png);
    expect(t.has("clip.mp4")).toBe(true);
    expect(t.has("bild.png")).toBe(true);
    const link = await t.link();
    expect(link).toMatch(/^https:\/\/mega\.nz\/folder\/[^#]+#.{22}$/);
    // nochmal fragen → derselbe Link
    expect(await t.link()).toBe(link);

    // der Ordner ist jetzt in der Liste, und ein zweites Öffnen sieht die Dateien (Fortsetzen)
    expect((await mega.folders(customs.id, true)).folders.map((f) => f.name)).toEqual(["2026-12", "Ahri – Halloween"]);
    const again = await mega.open(customs.id, "Ahri – Halloween");
    expect(again.has("clip.mp4")).toBe(true);
    expect(again.has("fehlt.png")).toBe(false);
    expect(await again.link()).toBe(link);
  });

  it("Ordner durchklicken holt den Dateibaum nicht jedes Mal neu von Mega", async () => {
    const customs = (await mega.folders(null)).folders[0];
    const before = treeLoads;
    // Fenster öffnen (gleicht im Hintergrund ab), nochmal öffnen, durchklicken: alles aus dem Zwischenspeicher
    await mega.folders(customs.id, true);
    await mega.folders(null, true);
    await mega.folders(customs.id);
    await mega.folders(null);
    expect(treeLoads - before).toBe(0);
    // ein Upload dagegen holt den Stand immer frisch – er entscheidet danach, was schon oben liegt
    await mega.open(customs.id, "Ahri – Halloween");
    expect(treeLoads - before).toBe(1);
  });

  it("nach einem Neustart wird der Dateibaum schon beim Öffnen des Check-Tabs vorgeladen", async () => {
    const state = (globalThis as unknown as { __megaJs: { storage: unknown; loadedAt: number } }).__megaJs;
    state.storage = null;
    state.loadedAt = 0;
    const before = treeLoads;
    expect((await mega.status()).connected).toBe(true);
    await mega.status();
    await until(() => !!state.storage);
    expect(state.storage).toBeTruthy();
    expect(treeLoads - before).toBe(1);
    // danach sind die Ordner sofort da
    expect((await mega.folders(null)).folders.map((f) => f.name)).toEqual(["Customs"]);
    expect(treeLoads - before).toBe(1);
  });

  it("mehrere Dateien gleichzeitig in denselben Ordner – alle kommen an, keine doppelt", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 80, height: 80, channels: 3, background: "#22aa66" } }).png().toBuffer();
    const big = path.join(root, "gross.mp4");
    writeFileSync(big, Buffer.alloc(900_000, 3));
    const t = await mega.open(null, "Parallel");
    const names = Array.from({ length: 8 }, (_, i) => (i % 2 ? `bild_${i}.png` : `clip_${i}.mp4`));
    let bytes = 0;
    await Promise.all(names.map((n) => t.put(n, n.endsWith(".png") ? png : { path: big, size: 900_000 }, (b) => (bytes += b))));
    expect(bytes).toBe(4 * png.length + 4 * 900_000);
    // frisch von Mega geholt: genau diese acht Dateien
    const again = await mega.open(null, "Parallel");
    expect(names.every((n) => again.has(n))).toBe(true);
    const state = (globalThis as unknown as { __megaJs: { storage: { files: Record<string, { name?: string; parent?: { name?: string } }> } } }).__megaJs;
    expect(Object.values(state.storage.files).filter((f) => f.parent?.name === "Parallel")).toHaveLength(8);
  });

  it("fehlende Datei → Fehler statt Hängen", async () => {
    const t = await mega.open(null, "Kaputt");
    await expect(t.put("weg.mp4", { path: path.join(root, "gibtsnicht.mp4"), size: 10 })).rejects.toThrow();
    expect(t.has("weg.mp4")).toBe(false);
  });

  it("Trennen vergisst die Sitzung", async () => {
    await mega.logout();
    expect(await mega.status()).toEqual({ connected: false, email: null });
    await expect(mega.open(null, "x")).rejects.toThrow(/Nicht bei Mega angemeldet/);
  });
});
