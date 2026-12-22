import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Check: zwei Sets zusammenlegen („Set_1_bonus“ → „Set_1“) und Sets umbenennen
const root = mkdtempSync(path.join(tmpdir(), "checkmerge-"));
const data = path.join(root, "data");
const checkDir = path.join(data, "check");
const inSet = (set: string, ...rest: string[]) => path.join(checkDir, set, ...rest);
/** Set direkt anlegen: Dateien (Name → Inhalt), ✓-Liste, Kunde, Aussortiertes */
const make = (set: string, files: Record<string, string>, o: { kept?: string[]; customer?: string; trash?: Record<string, string> } = {}) => {
  mkdirSync(inSet(set), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(inSet(set, name), content);
  if (o.trash) {
    mkdirSync(inSet(set, ".trash"), { recursive: true });
    for (const [name, content] of Object.entries(o.trash)) writeFileSync(inSet(set, ".trash", name), content);
  }
  writeFileSync(inSet(set, ".state.json"), JSON.stringify({ kept: o.kept ?? [], ...(o.customer ? { customer: o.customer } : {}) }));
};
const filesOf = (set: string, ...rest: string[]) => readdirSync(inSet(set, ...rest)).filter((f) => !f.startsWith(".")).sort();
let check: typeof import("@/lib/server/check");
let route: typeof import("@/app/api/check/route");
const post = async (json: unknown) => {
  const res = await route.POST(new NextRequest("http://x/api/check", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const setInfo = async (name: string) => (await check.listSets()).find((s) => s.name === name);

beforeAll(async () => {
  process.env.DATA_DIR = data;
  process.env.OUTPUT_DIR = path.join(root, "output");
  process.env.MEGA_FAKE_DIR = path.join(root, "mega");
  check = await import("@/lib/server/check");
  route = await import("@/app/api/check/route");
});
beforeEach(() => rmSync(checkDir, { recursive: true, force: true }));
afterAll(() => {
  delete process.env.MEGA_FAKE_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("Sets zusammenlegen", () => {
  it("alle Dateien wandern ins Ziel, das zweite Set verschwindet – ✓ bleiben erhalten", async () => {
    make("Set_1", { "a.png": "A", "b.png": "B" }, { kept: ["a.png"], customer: "Max" });
    make("Set_1_bonus", { "c.png": "C", "d.mp4": "D" }, { kept: ["c.png"] });
    const r = await check.mergeSets("Set_1_bonus", "Set_1");
    expect(r).toMatchObject({ moved: 2, duplicates: 0 });
    expect(filesOf("Set_1")).toEqual(["a.png", "b.png", "c.png", "d.mp4"]);
    expect(existsSync(inSet("Set_1_bonus"))).toBe(false);
    const { items } = await check.listItems("Set_1");
    expect(items.filter((i) => i.kept).map((i) => i.name)).toEqual(["a.png", "c.png"]);
    expect(await setInfo("Set_1")).toMatchObject({ count: 4, kept: 2, customer: "Max" });
    expect((await check.listSets()).map((s) => s.name)).toEqual(["Set_1"]);
  });

  it("gleicher Name, anderer Inhalt: beide bleiben (freier Name); dieselbe Datei doppelt: nur einmal", async () => {
    make("Set_1", { "a.png": "A", "b.png": "B" }, { kept: [] });
    make("bonus", { "a.png": "ANDERS", "b.png": "B", "c.png": "C" }, { kept: ["a.png", "b.png"] });
    const r = await check.mergeSets("bonus", "Set_1");
    expect(r).toMatchObject({ moved: 2, duplicates: 1 });
    expect(filesOf("Set_1")).toEqual(["a.png", "a_2.png", "b.png", "c.png"]);
    expect(readFileSync(inSet("Set_1", "a.png"), "utf8")).toBe("A");
    expect(readFileSync(inSet("Set_1", "a_2.png"), "utf8")).toBe("ANDERS");
    // ✓ zieht mit um – auch unter dem neuen Namen und auf die schon vorhandene gleiche Datei
    const { items } = await check.listItems("Set_1");
    expect(items.filter((i) => i.kept).map((i) => i.name)).toEqual(["a_2.png", "b.png"]);
  });

  it("Aussortiertes zieht mit um (Rückgängig geht weiter, 7-Tage-Frist läuft weiter) und überschreibt nichts", async () => {
    make("Set_1", { "a.png": "A" }, { trash: { "x.png": "X-ziel" } });
    make("bonus", { "c.png": "C" }, { trash: { "x.png": "X-bonus", "a.png": "A-weg" } });
    const old = new Date(Date.now() - 3 * 24 * 3600_000);
    utimesSync(inSet("bonus", ".trash", "x.png"), old, old);
    await check.mergeSets("bonus", "Set_1");
    expect(filesOf("Set_1")).toEqual(["a.png", "c.png"]);
    // Namen sind über Set und Papierkorb hinweg eindeutig – sonst würde „Rückgängig“ etwas überschreiben
    expect(filesOf("Set_1", ".trash")).toEqual(["a_2.png", "x.png", "x_2.png"]);
    expect(readFileSync(inSet("Set_1", ".trash", "x.png"), "utf8")).toBe("X-ziel");
    expect(Math.abs(statSync(inSet("Set_1", ".trash", "x_2.png")).mtimeMs - old.getTime())).toBeLessThan(2000);
    expect((await setInfo("Set_1"))?.trash).toBe(3);
  });

  it("Kunde: der des Ziels bleibt; hat das Ziel keinen, kommt er vom verschobenen Set", async () => {
    make("ziel", { "a.png": "A" }, { customer: "Anna" });
    make("quelle", { "b.png": "B" }, { customer: "Ben" });
    expect((await check.mergeSets("quelle", "ziel")).customer).toBe("Anna");
    make("ohne", { "c.png": "C" });
    make("mit", { "d.png": "D" }, { customer: "Cleo" });
    expect((await check.mergeSets("mit", "ohne")).customer).toBe("Cleo");
    expect((await setInfo("ohne"))?.customer).toBe("Cleo");
  });

  it("Fehler: sich selbst, unbekanntes Set, ungültiger Name – nichts geht verloren", async () => {
    make("Set_1", { "a.png": "A" });
    await expect(check.mergeSets("Set_1", "Set_1")).rejects.toThrow(/selbst/);
    await expect(check.mergeSets("Set_1", "gibtsnicht")).rejects.toThrow(/gibt es nicht/);
    await expect(check.mergeSets("gibtsnicht", "Set_1")).rejects.toThrow(/gibt es nicht/);
    await expect(check.mergeSets("../x", "Set_1")).rejects.toThrow(/Ungültig/);
    expect(filesOf("Set_1")).toEqual(["a.png"]);
    expect(existsSync(inSet("gibtsnicht"))).toBe(false);
  });

  it("zwei Aufrufe gleichzeitig (hin und zurück) blockieren sich nicht und verlieren nichts", async () => {
    make("a", { "1.png": "1" });
    make("b", { "2.png": "2" });
    const results = await Promise.allSettled([check.mergeSets("a", "b"), check.mergeSets("b", "a")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const left = (await check.listSets()).map((s) => s.name);
    expect(left).toHaveLength(1);
    expect(filesOf(left[0])).toEqual(["1.png", "2.png"]);
  });

  it("über die App: Aktion „merge“", async () => {
    make("Set_1", { "a.png": "A" });
    make("Set_1_bonus", { "b.png": "B" });
    const r = await post({ action: "merge", set: "Set_1_bonus", into: "Set_1" });
    expect(r).toMatchObject({ status: 200, body: { ok: true, moved: 1, duplicates: 0, into: "Set_1" } });
    expect((await post({ action: "merge", set: "Set_1", into: "weg" })).status).toBe(400);
  });
});

describe("Ordner „Own“", () => {
  const ownOf = async (name: string) => (await setInfo(name))?.own;
  it("Set nach Own legen und zurück – bleibt bei Kunde ändern, ✓, Umbenennen und Zusammenlegen erhalten", async () => {
    make("meins", { "a.png": "A", "b.png": "B" }, { customer: "Max" });
    make("bonus", { "c.png": "C" });
    expect(await ownOf("meins")).toBe(false);
    expect(await post({ action: "own", set: "meins", own: true })).toMatchObject({ status: 200, body: { ok: true, own: true } });
    expect(await ownOf("meins")).toBe(true);
    expect(await ownOf("bonus")).toBe(false);

    await post({ action: "customer", set: "meins", customer: "Maxine" });
    await post({ action: "keep", set: "meins", file: "a.png" });
    expect(await setInfo("meins")).toMatchObject({ own: true, customer: "Maxine", kept: 1 });
    await post({ action: "merge", set: "bonus", into: "meins" });
    await post({ action: "rename", set: "meins", name: "meins2" });
    expect(await setInfo("meins2")).toMatchObject({ own: true, customer: "Maxine", kept: 1, count: 3 });

    expect((await post({ action: "own", set: "meins2", own: false })).body.own).toBe(false);
    expect(await setInfo("meins2")).toMatchObject({ own: false, customer: "Maxine", kept: 1 });
    expect(JSON.parse(readFileSync(inSet("meins2", ".state.json"), "utf8")).own).toBeUndefined();
  });
  it("ein Own-Set in ein normales gelegt: das Ziel bleibt, wo es ist; unbekanntes Set → Fehler", async () => {
    make("ziel", { "a.png": "A" });
    make("eigenes", { "b.png": "B" });
    await post({ action: "own", set: "eigenes", own: true });
    await post({ action: "merge", set: "eigenes", into: "ziel" });
    expect(await ownOf("ziel")).toBe(false);
    expect((await post({ action: "own", set: "weg", own: true })).status).toBe(400);
  });
});

describe("Set umbenennen", () => {
  it("neuer Name, alles andere bleibt (Dateien, ✓, Kunde, Aussortiertes)", async () => {
    make("wai_2026-12-09", { "a.png": "A", "b.png": "B" }, { kept: ["a.png"], customer: "Max", trash: { "x.png": "X" } });
    expect(await check.renameSet("wai_2026-12-09", "  Max Strand Set ")).toBe("Max_Strand_Set");
    expect(existsSync(inSet("wai_2026-12-09"))).toBe(false);
    expect(await setInfo("Max_Strand_Set")).toMatchObject({ count: 2, kept: 1, trash: 1, customer: "Max" });
    // prüfen geht unter dem neuen Namen weiter
    await check.keepItem("Max_Strand_Set", "b.png");
    expect((await setInfo("Max_Strand_Set"))?.kept).toBe(2);
  });

  it("Name schon vergeben, leer oder unverändert", async () => {
    make("eins", { "a.png": "A" });
    make("zwei", { "b.png": "B" });
    await expect(check.renameSet("eins", "zwei")).rejects.toThrow(/gibt es schon/);
    await expect(check.renameSet("eins", "  ")).rejects.toThrow(/Name fehlt/);
    await expect(check.renameSet("eins", "äöü")).rejects.toThrow(/Name fehlt/);
    await expect(check.renameSet("weg", "neu")).rejects.toThrow(/gibt es nicht/);
    expect(await check.renameSet("eins", "eins")).toBe("eins");
    expect(filesOf("eins")).toEqual(["a.png"]);
    expect(filesOf("zwei")).toEqual(["b.png"]);
  });

  it("über die App: Aktion „rename“ – ein fertiger Mega-Upload zeigt weiter den Kunden des Sets", async () => {
    const mega = await import("@/app/api/mega/route");
    const megaPost = async (json: unknown) => (await (await mega.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }))).json()) as Record<string, any>;
    const uploads = async () => ((await (await mega.GET(new NextRequest("http://x/api/mega"))).json()) as Record<string, any>).uploads as Record<string, any>[];
    make("alt", { "a.png": "A" }, { customer: "Max" });
    await megaPost({ action: "login", email: "a@b.de", password: "test" });
    const up = await megaPost({ action: "upload", set: "alt", name: "alt", targetId: "", targetPath: "Cloud" });
    expect(up.upload?.id, JSON.stringify(up)).toBeTruthy();
    const { idle } = await import("@/lib/server/megaUploads");
    await idle();

    const r = await post({ action: "rename", set: "alt", name: "Neu 1" });
    expect(r).toMatchObject({ status: 200, body: { ok: true, name: "Neu_1" } });
    expect((await check.listSets()).map((s) => s.name)).toEqual(["Neu_1"]);
    expect((await post({ action: "rename", set: "Neu_1", name: "" })).status).toBe(400);

    // Kunde nachträglich korrigiert → gilt auch für den Upload, obwohl das Set inzwischen anders heißt
    await post({ action: "customer", set: "Neu_1", customer: "Maxine" });
    expect((await uploads())[0]).toMatchObject({ name: "alt", customer: "Maxine", set: "Neu_1" });
  });

  it("während ein Set zu Mega hochlädt, wird es nicht umbenannt oder verschoben", async () => {
    const mega = await import("@/app/api/mega/route");
    const megaPost = async (json: unknown) => (await (await mega.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }))).json()) as Record<string, any>;
    make("laeuft", Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`bild_${i}.png`, `inhalt ${i}`])));
    make("anderes", { "z.png": "Z" });
    await megaPost({ action: "login", email: "a@b.de", password: "test" });
    process.env.MEGA_FAKE_DELAY_MS = "20";
    const up = await megaPost({ action: "upload", set: "laeuft", name: "laeuft-oben", targetId: "", targetPath: "Cloud" });
    expect(up.upload?.id, JSON.stringify(up)).toBeTruthy();
    const rename = await post({ action: "rename", set: "laeuft", name: "fertig" });
    const merge = await post({ action: "merge", set: "laeuft", into: "anderes" });
    delete process.env.MEGA_FAKE_DELAY_MS;
    const { idle } = await import("@/lib/server/megaUploads");
    await idle();
    expect(rename.status).toBe(400);
    expect(rename.body.error).toMatch(/Mega/);
    expect(merge.status).toBe(400);
    expect(filesOf("laeuft")).toHaveLength(30);
    // danach geht es
    expect((await post({ action: "merge", set: "laeuft", into: "anderes" })).status).toBe(200);
    expect(filesOf("anderes")).toHaveLength(31);
  });
});
