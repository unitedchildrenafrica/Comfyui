import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanFileTitle, filesNamed } from "@/lib/check";

// Check: nach dem Prüfen alle Dateien eines Sets durchbenennen („Rapunzel“ → Rapunzel 1, Rapunzel 2 …)
const root = mkdtempSync(path.join(tmpdir(), "checktitle-"));
const data = path.join(root, "data");
const out = path.join(root, "output");
const checkDir = path.join(data, "check");
const inSet = (set: string, ...rest: string[]) => path.join(checkDir, set, ...rest);
const make = (set: string, files: Record<string, string>, o: { kept?: string[]; customer?: string; trash?: Record<string, string> } = {}) => {
  mkdirSync(inSet(set), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(inSet(set, name), content);
  if (o.trash) {
    mkdirSync(inSet(set, ".trash"), { recursive: true });
    for (const [name, content] of Object.entries(o.trash)) writeFileSync(inSet(set, ".trash", name), content);
  }
  writeFileSync(inSet(set, ".state.json"), JSON.stringify({ kept: o.kept ?? [], ...(o.customer ? { customer: o.customer } : {}) }));
};
/** Dateien des Sets als Name → Inhalt */
const content = (set: string, ...rest: string[]) =>
  Object.fromEntries(
    readdirSync(inSet(set, ...rest))
      .filter((f) => !f.startsWith("."))
      .sort((a, b) => a.localeCompare(b, "de", { numeric: true }))
      .map((f) => [f, readFileSync(inSet(set, ...rest, f), "utf8")]),
  );
let check: typeof import("@/lib/server/check");
let route: typeof import("@/app/api/check/route");
const post = async (json: unknown) => {
  const res = await route.POST(new NextRequest("http://x/api/check", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const setInfo = async (name: string) => (await check.listSets()).find((s) => s.name === name);

beforeAll(async () => {
  process.env.DATA_DIR = data;
  process.env.OUTPUT_DIR = out;
  process.env.MEGA_FAKE_DIR = path.join(root, "mega");
  check = await import("@/lib/server/check");
  route = await import("@/app/api/check/route");
});
beforeEach(() => {
  rmSync(checkDir, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});
afterAll(() => {
  delete process.env.MEGA_FAKE_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("Titel", () => {
  it("wie eingegeben, nur ohne Zeichen, die in Dateinamen stören", () => {
    expect(cleanFileTitle("  Rapunzel  ")).toBe("Rapunzel");
    expect(cleanFileTitle("Rapunzel   im Turm")).toBe("Rapunzel im Turm");
    expect(cleanFileTitle("Elsa & Anna (Winter)")).toBe("Elsa & Anna (Winter)");
    expect(cleanFileTitle("Schöne Grüße")).toBe("Schöne Grüße");
    expect(cleanFileTitle('../a/b\\c:"d"?*<>|')).toBe("abcd");
    expect(cleanFileTitle("-rf .versteckt")).toBe("rf .versteckt");
    expect(cleanFileTitle("'zitat'")).toBe("zitat");
    expect(cleanFileTitle("Punkt am Ende...")).toBe("Punkt am Ende");
    expect(cleanFileTitle("x".repeat(100))).toHaveLength(60);
    expect(cleanFileTitle("  ")).toBe("");
    expect(cleanFileTitle(null)).toBe("");
  });
  it("erkennt, ob ein Set schon so benannt ist", () => {
    expect(filesNamed("Rapunzel", ["Rapunzel 1.png", "Rapunzel 2.mp4", "Rapunzel 10.png"])).toBe(true);
    expect(filesNamed("Rapunzel", ["Rapunzel 1.png", "bild_2.png"])).toBe(false);
    expect(filesNamed("Rapunzel", ["Rapunzel 1b.png"])).toBe(false);
    expect(filesNamed("Rapunzel", [])).toBe(false);
    expect(filesNamed("", ["a.png"])).toBe(false);
  });
});

describe("Dateien eines Sets durchbenennen", () => {
  it("alle der Reihe nach: Titel 1, Titel 2 … – Reihenfolge, Endung, ✓ und Kunde bleiben", async () => {
    make("rapunzel", { "bild_1.png": "eins", "bild_2.png": "zwei", "bild_10.png": "zehn", "clip.mp4": "video" }, { kept: ["bild_1.png", "bild_10.png"], customer: "Max" });
    expect(await setInfo("rapunzel")).toMatchObject({ title: "", named: false });
    const r = await check.titleFiles("rapunzel", "  Rapunzel ");
    expect(r).toEqual({ title: "Rapunzel", count: 4, renamed: 4 });
    expect(content("rapunzel")).toEqual({ "Rapunzel 1.png": "eins", "Rapunzel 2.png": "zwei", "Rapunzel 3.png": "zehn", "Rapunzel 4.mp4": "video" });
    const list = await check.listItems("rapunzel");
    expect(list.items.filter((i) => i.kept).map((i) => i.name)).toEqual(["Rapunzel 1.png", "Rapunzel 3.png"]);
    expect(list).toMatchObject({ title: "Rapunzel", named: true });
    expect(await setInfo("rapunzel")).toMatchObject({ title: "Rapunzel", named: true, customer: "Max", count: 4, kept: 2, cover: "Rapunzel 1.png" });
    // prüfen geht mit den neuen Namen weiter
    await check.keepItem("rapunzel", "Rapunzel 2.png");
    expect((await setInfo("rapunzel"))?.kept).toBe(3);
  });

  it("nochmal mit demselben Titel ändert nichts; nach dem Aussortieren schließt es die Lücke; neuer Titel geht auch", async () => {
    make("s", { "a.png": "A", "b.png": "B", "c.png": "C" });
    await check.titleFiles("s", "Rapunzel");
    expect(await check.titleFiles("s", "Rapunzel")).toEqual({ title: "Rapunzel", count: 3, renamed: 0 });
    await check.dropItem("s", "Rapunzel 2.png");
    expect(await check.titleFiles("s", "Rapunzel")).toEqual({ title: "Rapunzel", count: 2, renamed: 1 });
    expect(content("s")).toEqual({ "Rapunzel 1.png": "A", "Rapunzel 2.png": "C" });
    // das Aussortierte wurde nicht überschrieben und lässt sich zurückholen, ohne etwas zu überschreiben
    const trashed = Object.keys(content("s", ".trash"));
    expect(trashed).toHaveLength(1);
    expect(trashed[0]).not.toBe("Rapunzel 2.png");
    await check.undoItem("s", trashed[0]);
    expect(Object.values(content("s")).sort()).toEqual(["A", "B", "C"]);
    await check.titleFiles("s", "Elsa");
    expect(Object.keys(content("s"))).toEqual(["Elsa 1.png", "Elsa 2.png", "Elsa 3.png"]);
    expect(Object.values(content("s")).sort()).toEqual(["A", "B", "C"]);
  });

  it("Namen, die sich überschneiden, gehen nicht verloren (Titel 2 wird Titel 1 …)", async () => {
    make("s", { "Rapunzel 2.png": "zwei", "Rapunzel 3.png": "drei", "Rapunzel 5.png": "fuenf" }, { kept: ["Rapunzel 3.png"] });
    await check.titleFiles("s", "Rapunzel");
    expect(content("s")).toEqual({ "Rapunzel 1.png": "zwei", "Rapunzel 2.png": "drei", "Rapunzel 3.png": "fuenf" });
    expect((await check.listItems("s")).items.filter((i) => i.kept).map((i) => i.name)).toEqual(["Rapunzel 2.png"]);
  });

  it("Fehler: Titel fehlt, Set leer oder unbekannt", async () => {
    make("s", { "a.png": "A" });
    make("leer", {});
    await expect(check.titleFiles("s", "  ")).rejects.toThrow(/Titel fehlt/);
    await expect(check.titleFiles("s", "???")).rejects.toThrow(/Titel fehlt/);
    await expect(check.titleFiles("leer", "x")).rejects.toThrow(/leer/);
    await expect(check.titleFiles("weg", "x")).rejects.toThrow(/gibt es nicht/);
    expect(content("s")).toEqual({ "a.png": "A" });
  });

  it("dasselbe nochmal aus der Galerie schicken verdoppelt auch nach dem Umbenennen nichts", async () => {
    for (const [name, c] of [["bild_1.png", "eins"], ["bild_2.png", "zwei"], ["bild_3.png", "drei"]]) {
      mkdirSync(path.join(out, "rapunzel"), { recursive: true });
      writeFileSync(path.join(out, "rapunzel", name), c);
    }
    expect((await check.copyToCheck({ folders: ["rapunzel"] })).copied).toBe(3);
    await check.dropItem("rapunzel", "bild_2.png");
    await check.titleFiles("rapunzel", "Rapunzel");
    expect(content("rapunzel")).toEqual({ "Rapunzel 1.png": "eins", "Rapunzel 2.png": "drei" });
    // nochmal schicken: nichts Neues, Aussortiertes kommt nicht zurück
    expect(await check.copyToCheck({ folders: ["rapunzel"] })).toMatchObject({ copied: 0, skipped: 3 });
    // ein wirklich neues Bild kommt dazu – das Set gilt dann nicht mehr als fertig benannt
    writeFileSync(path.join(out, "rapunzel", "bild_4.png"), "vier");
    expect(await check.copyToCheck({ folders: ["rapunzel"] })).toMatchObject({ copied: 1, skipped: 3 });
    expect(await setInfo("rapunzel")).toMatchObject({ title: "Rapunzel", named: false, count: 3 });
    await check.titleFiles("rapunzel", "Rapunzel");
    expect(await check.copyToCheck({ folders: ["rapunzel"] })).toMatchObject({ copied: 0, skipped: 4 });
  });

  it("Zusammenlegen und Set umbenennen: Titel bleibt, Herkunft der Dateien auch", async () => {
    mkdirSync(path.join(out, "bonus"), { recursive: true });
    writeFileSync(path.join(out, "bonus", "x.png"), "X");
    await check.copyToCheck({ folders: ["bonus"] });
    await check.titleFiles("bonus", "Bonus");
    make("haupt", { "a.png": "A" });
    await check.titleFiles("haupt", "Rapunzel");
    await check.mergeSets("bonus", "haupt");
    expect(await setInfo("haupt")).toMatchObject({ title: "Rapunzel", named: false, count: 2 });
    await check.titleFiles("haupt", "Rapunzel");
    await check.renameSet("haupt", "bonus");
    expect(content("bonus")).toEqual({ "Rapunzel 1.png": "X", "Rapunzel 2.png": "A" });
    expect(await check.copyToCheck({ folders: ["bonus"] })).toMatchObject({ copied: 0, skipped: 1 });
  });

  it("über die App: Aktion „title“ – nicht während das Set zu Mega hochlädt", async () => {
    make("s", Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`bild_${i + 1}.png`, `inhalt ${i}`])));
    expect((await post({ action: "title", set: "s", title: "" })).status).toBe(400);
    const mega = await import("@/app/api/mega/route");
    const megaPost = async (json: unknown) => (await (await mega.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }))).json()) as Record<string, any>;
    await megaPost({ action: "login", email: "a@b.de", password: "test" });
    process.env.MEGA_FAKE_DELAY_MS = "20";
    const up = await megaPost({ action: "upload", set: "s", name: "s", targetId: "", targetPath: "Cloud" });
    expect(up.upload?.id, JSON.stringify(up)).toBeTruthy();
    const during = await post({ action: "title", set: "s", title: "Rapunzel" });
    delete process.env.MEGA_FAKE_DELAY_MS;
    const { idle } = await import("@/lib/server/megaUploads");
    await idle();
    expect(during.status).toBe(400);
    expect(during.body.error).toMatch(/Mega/);
    expect(existsSync(inSet("s", "bild_1.png"))).toBe(true);
    const after = await post({ action: "title", set: "s", title: "Rapunzel" });
    expect(after).toMatchObject({ status: 200, body: { ok: true, title: "Rapunzel", count: 20, renamed: 20 } });
    expect(Object.keys(content("s"))[19]).toBe("Rapunzel 20.png");
  });
});
