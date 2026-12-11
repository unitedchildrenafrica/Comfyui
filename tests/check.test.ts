import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkKind, cleanSetName, freeName, nextOpen } from "@/lib/check";

const root = mkdtempSync(path.join(tmpdir(), "check-"));
const out = path.join(root, "output");
const data = path.join(root, "data");
const put = (rel: string, bytes = 10) => {
  mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  writeFileSync(path.join(out, rel), Buffer.alloc(bytes));
};
const inSet = (set: string, ...rest: string[]) => path.join(data, "check", set, ...rest);
beforeAll(() => {
  process.env.DATA_DIR = data;
  process.env.OUTPUT_DIR = out;
  put("anna/bild_1.png");
  put("anna/bild_2.png");
  put("anna/bild_10.png");
  put("anna/clip.mp4", 50);
  put("anna/ton.wav"); // kein Bild/Video – bleibt liegen
  put("wai/2026-12-09/a.png");
  put("wai/2026-12-09/sub/a.png"); // gleicher Name im Unterordner
  put("wai/andere.png");
  put("pony/x.png");
  put("pony/y.png");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Namen und Reihenfolge", () => {
  it("Set-Namen aus Galerie-Ordnern", () => {
    expect(cleanSetName("wai/2026-12-09")).toBe("wai_2026-12-09");
    expect(cleanSetName("  Anna Strand ")).toBe("Anna_Strand");
    expect(cleanSetName("../etc")).toBe("_etc");
    expect(cleanSetName(".versteckt")).toBe("versteckt");
    expect(cleanSetName("//")).toBeNull();
    expect(cleanSetName("äöü")).toBeNull();
  });
  it("Dateiarten", () => {
    expect(checkKind("a.PNG")).toBe("image");
    expect(checkKind("a.mp4")).toBe("video");
    expect(checkKind("a.wav")).toBeNull();
  });
  it("freier Name bei Dopplungen", () => {
    expect(freeName("a.png", new Set())).toBe("a.png");
    expect(freeName("a.png", new Set(["a.png", "a_2.png"]))).toBe("a_3.png");
  });
  it("nächstes offenes Bild mit Umlauf", () => {
    const items = [{ kept: true }, { kept: false }, { kept: true }, { kept: false }];
    expect(nextOpen(items, 0)).toBe(1);
    expect(nextOpen(items, 2)).toBe(3);
    expect(nextOpen(items, 4)).toBe(1);
    expect(nextOpen([{ kept: true }], 0)).toBe(-1);
    expect(nextOpen([], 0)).toBe(-1);
  });
});

describe("Aus der Galerie nach Check verschieben", () => {
  it("ganzer Ordner wird ein Set, die Galerie ist danach leer", async () => {
    const { moveToCheck, listSets, listItems } = await import("@/lib/server/check");
    const r = await moveToCheck({ folders: ["anna"] });
    expect(r).toMatchObject({ sets: ["anna"], moved: 4, failed: [] });
    expect(existsSync(path.join(out, "anna/bild_1.png"))).toBe(false);
    // Audio ist kein Bild/Video und bleibt in der Galerie
    expect(existsSync(path.join(out, "anna/ton.wav"))).toBe(true);
    const sets = await listSets();
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ name: "anna", count: 4, bytes: 80, kept: 0, trash: 0, cover: "bild_1.png" });
    // natürliche Reihenfolge: 2 vor 10
    expect((await listItems("anna")).items.map((i) => i.name)).toEqual(["bild_1.png", "bild_2.png", "bild_10.png", "clip.mp4"]);
  });

  it("Unterordner landen im selben Set, gleiche Namen werden eindeutig; leere Ordner verschwinden", async () => {
    const { moveToCheck, listItems } = await import("@/lib/server/check");
    const r = await moveToCheck({ folders: ["wai/2026-12-09", "wai/2026-12-09/sub"] });
    expect(r).toMatchObject({ sets: ["wai_2026-12-09"], moved: 2 });
    expect((await listItems("wai_2026-12-09")).items.map((i) => i.name).sort()).toEqual(["a.png", "a_2.png"]);
    expect(existsSync(path.join(out, "wai/2026-12-09"))).toBe(false);
    expect(existsSync(path.join(out, "wai/andere.png"))).toBe(true);
  });

  it("einzelne Dateien in ein benanntes Set", async () => {
    const { moveToCheck, listItems } = await import("@/lib/server/check");
    await expect(moveToCheck({ files: [{ filename: "x.png", subfolder: "pony" }] })).rejects.toThrow(/Name/);
    const r = await moveToCheck({ files: [{ filename: "x.png", subfolder: "pony" }, { filename: "gibtsnicht.png", subfolder: "pony" }], name: "Pony Auswahl" });
    expect(r).toMatchObject({ sets: ["Pony_Auswahl"], moved: 1, failed: [] });
    expect((await listItems("Pony_Auswahl")).items.map((i) => i.name)).toEqual(["x.png"]);
    expect(existsSync(path.join(out, "pony/y.png"))).toBe(true);
  });

  it("ungültige Ordner und Ausbruchsversuche", async () => {
    const { moveToCheck, checkFilePath } = await import("@/lib/server/check");
    await expect(moveToCheck({ folders: ["../data"] })).rejects.toThrow();
    await expect(moveToCheck({ folders: [""] })).rejects.toThrow();
    await expect(moveToCheck({})).rejects.toThrow();
    expect(checkFilePath("anna", "../x.png")).toBeNull();
    expect(checkFilePath("../anna", "x.png")).toBeNull();
    expect(checkFilePath("anna", ".state.json")).toBeNull();
  });

  it("Favoriten bleiben zusätzlich unter ⭐ erhalten", async () => {
    const { saveFavorites, getFavorites } = await import("@/lib/server/store");
    const { moveToCheck, listItems } = await import("@/lib/server/check");
    put("fav/stern.png");
    put("fav/normal.png");
    await saveFavorites([{ filename: "stern.png", subfolder: "fav", type: "output", kind: "image" } as never]);
    const r = await moveToCheck({ folders: ["fav"] });
    expect(r).toMatchObject({ moved: 2, failed: [] });
    expect((await listItems("fav")).items.map((i) => i.name)).toEqual(["normal.png", "stern.png"]);
    expect(existsSync(path.join(data, "favorites-files/fav/stern.png"))).toBe(true);
    expect((await getFavorites())[0].type).toBe("favorite");
  });
});

describe("Aussortieren", () => {
  it("✓ behält, ✗ legt in den Papierkorb, Rückgängig holt zurück", async () => {
    const { keepItem, dropItem, undoItem, listItems, listSets } = await import("@/lib/server/check");
    await keepItem("anna", "bild_1.png");
    await dropItem("anna", "bild_2.png");
    let s = await listItems("anna");
    expect(s.items.map((i) => [i.name, i.kept])).toEqual([["bild_1.png", true], ["bild_10.png", false], ["clip.mp4", false]]);
    expect(s.trash).toBe(1);
    expect(existsSync(inSet("anna", ".trash", "bild_2.png"))).toBe(true);
    expect((await listSets()).find((x) => x.name === "anna")).toMatchObject({ count: 3, kept: 1, trash: 1 });

    await undoItem("anna", "bild_2.png"); // ✗ zurück
    await undoItem("anna", "bild_1.png"); // ✓ zurück
    s = await listItems("anna");
    expect(s.items.map((i) => [i.name, i.kept])).toEqual([["bild_1.png", false], ["bild_2.png", false], ["bild_10.png", false], ["clip.mp4", false]]);
    expect(s.trash).toBe(0);
  });

  it("schnelles Tippen: gleichzeitige Aktionen gehen nicht verloren", async () => {
    const { keepItem, dropItem, listItems, resetSet } = await import("@/lib/server/check");
    await Promise.all([keepItem("anna", "bild_1.png"), keepItem("anna", "bild_2.png"), keepItem("anna", "bild_10.png"), dropItem("anna", "clip.mp4")]);
    const s = await listItems("anna");
    expect(s.items.map((i) => [i.name, i.kept])).toEqual([["bild_1.png", true], ["bild_2.png", true], ["bild_10.png", true]]);
    expect(s.trash).toBe(1);
    await resetSet("anna");
    expect((await listItems("anna")).items.every((i) => !i.kept)).toBe(true);
  });

  it("Fehler bei unbekannter Datei, ZIP ohne Papierkorb", async () => {
    const { keepItem, dropItem, setFiles } = await import("@/lib/server/check");
    await expect(keepItem("anna", "fehlt.png")).rejects.toThrow(/gibt es nicht/);
    await expect(dropItem("anna", "fehlt.png")).rejects.toThrow(/gibt es nicht/);
    expect((await setFiles("anna")).map((f) => f.rel)).toEqual(["anna/bild_1.png", "anna/bild_2.png", "anna/bild_10.png"]);
  });

  it("Papierkorb: von Hand leeren, alte Einträge verschwinden von selbst", async () => {
    const { dropItem, purgeTrash, listSets } = await import("@/lib/server/check");
    expect(await purgeTrash("anna")).toBe(1);
    expect(existsSync(inSet("anna", ".trash"))).toBe(false);
    await dropItem("anna", "bild_10.png");
    await dropItem("anna", "bild_2.png");
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    utimesSync(inSet("anna", ".trash", "bild_10.png"), old, old);
    expect((await listSets()).find((x) => x.name === "anna")).toMatchObject({ count: 1, trash: 1 });
    expect(readdirSync(inSet("anna", ".trash"))).toEqual(["bild_2.png"]);
  });

  it("Set löschen", async () => {
    const { deleteSet, listSets } = await import("@/lib/server/check");
    await deleteSet("anna");
    expect(existsSync(inSet("anna"))).toBe(false);
    expect((await listSets()).some((x) => x.name === "anna")).toBe(false);
  });
});
