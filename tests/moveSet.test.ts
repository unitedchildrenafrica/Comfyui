import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobRecord } from "@/lib/types";

// Set, dessen Ordnername früher verworfen wurde, nachträglich in seinen eigenen Ordner verschieben
describe("Set in eigenen Ordner verschieben (Server-Modus)", () => {
  let root = "";
  let outputs: typeof import("@/lib/server/outputs");
  let mirror: typeof import("@/lib/server/mirror");
  let store: typeof import("@/lib/server/store");
  const env = { ...process.env };

  const job = (promptId: string, folder: string): JobRecord =>
    ({ promptId, kind: "image", generator: "wai", settings: { generator: "wai", folder }, seed: 1, label: promptId, createdAt: 1000 }) as unknown as JobRecord;
  const put = async (subfolder: string, filename: string, promptId: string, extra: Record<string, unknown> = {}) => {
    mkdirSync(path.join(root, "output", subfolder), { recursive: true });
    writeFileSync(path.join(root, "output", subfolder, filename), promptId);
    await mirror.addLocalFile({ filename, subfolder, kind: "image", promptId, timestamp: 1000, durationMs: null, ...extra });
  };
  const here = (sub: string) => (existsSync(path.join(root, "output", sub)) ? readdirSync(path.join(root, "output", sub)).sort() : []);

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "move-"));
    process.env.DATA_DIR = path.join(root, "data");
    process.env.OUTPUT_DIR = path.join(root, "output");
    process.env.SERVER_MODE = "1";
    mkdirSync(path.join(root, "output"), { recursive: true });
    outputs = await import("@/lib/server/outputs");
    mirror = await import("@/lib/server/mirror");
    store = await import("@/lib/server/store");

    // Set mit verworfenem Namen: liegt im Standard-Ordner „wai“
    for (const n of [1, 2, 3]) {
      await store.saveJob(job(`lara${n}`, "Lara's Set (Strand)"));
      await put("wai", `set_00${n}_00001_.png`, `lara${n}`);
    }
    // vom Spiegel umbenannte Kopie (Pod-Name war schon vergeben)
    await store.saveJob(job("lara4", "Lara's Set (Strand)"));
    await put("wai", "set_004_00001___lara4.png", "lara4", { podFilename: "set_004_00001_.png" });
    // normales Set im Standard-Ordner und eines mit gültigem eigenem Ordner – bleiben, wo sie sind
    await store.saveJob(job("plain", ""));
    await put("wai", "bild_00001_.png", "plain");
    await store.saveJob(job("ok", "serie1"));
    await put("serie1", "a_00001_.png", "ok");
    // Datei ohne gespeicherten Job
    await put("wai", "fremd_00001_.png", "unbekannt");
  });

  afterAll(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });

  it("findet nur das Set mit dem verworfenen Ordnernamen", async () => {
    const sets = await outputs.straySets();
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ name: "Lara's Set (Strand)", target: "Laras_Set_Strand", from: ["wai"] });
    expect(sets[0].files).toHaveLength(4);
  });

  it("verschiebt Dateien, Galerie-Index und Favoriten; der Rest bleibt", async () => {
    await store.saveFavorites([
      { filename: "set_001_00001_.png", subfolder: "wai", type: "output", kind: "image", promptId: "lara1", label: "x", timestamp: 1000 },
      { filename: "bild_00001_.png", subfolder: "wai", type: "output", kind: "image", promptId: "plain", label: "y", timestamp: 1000 },
    ]);
    // im Zielordner liegt schon eine Datei mit gleichem Namen → die neue bekommt einen freien Namen
    await put("Laras_Set_Strand", "set_002_00001_.png", "alt");

    const r = await outputs.moveStraySet("Laras_Set_Strand");
    expect(r).toMatchObject({ moved: 4, failed: [], folder: "Laras_Set_Strand" });
    expect(here("wai")).toEqual(["bild_00001_.png", "fremd_00001_.png"]);
    expect(here("Laras_Set_Strand")).toEqual(["set_001_00001_.png", "set_002_00001_.png", "set_002_00001__2.png", "set_003_00001_.png", "set_004_00001___lara4.png"]);

    const idx = await mirror.listMirrored();
    const of = (promptId: string) => idx.filter((m) => m.promptId === promptId).map((m) => `${m.subfolder}/${m.filename}`);
    expect(of("lara1")).toEqual(["Laras_Set_Strand/set_001_00001_.png"]);
    expect(of("lara2")).toEqual(["Laras_Set_Strand/set_002_00001__2.png"]);
    expect(of("alt")).toEqual(["Laras_Set_Strand/set_002_00001_.png"]);
    expect(of("plain")).toEqual(["wai/bild_00001_.png"]);
    expect(idx.find((m) => m.promptId === "lara4")?.podFilename).toBeUndefined();

    // der alte Platz gilt als gelöscht → der Spiegel holt die Datei nicht noch einmal vom Pod (auch nicht unter dem Pod-Namen)
    const deleted = await mirror.deletedMap();
    expect(mirror.isDeleted(deleted, { subfolder: "wai", filename: "set_001_00001_.png" }, 1000)).toBe(true);
    expect(mirror.isDeleted(deleted, { subfolder: "wai", filename: "set_004_00001_.png" }, 1000)).toBe(true);
    expect(mirror.isDeleted(deleted, { subfolder: "wai", filename: "bild_00001_.png" }, 1000)).toBe(false);

    const favs = await store.getFavorites();
    expect(favs.map((f) => `${f.subfolder}/${f.filename}`)).toEqual(["Laras_Set_Strand/set_001_00001_.png", "wai/bild_00001_.png"]);

    expect(await outputs.straySets()).toEqual([]);
    await expect(outputs.moveStraySet("Laras_Set_Strand")).rejects.toThrow(/schon in seinem Ordner/);
  });

  it("lehnt ungültige Ziele ab", async () => {
    const f = [{ filename: "bild_00001_.png", subfolder: "wai" }];
    await expect(outputs.moveFiles(f, "..")).rejects.toThrow(/Ungültiger Ordnername/);
    await expect(outputs.moveFiles(f, "hd")).rejects.toThrow(/Ungültiger Ordnername/);
    const r = await outputs.moveFiles([{ filename: "../x.png", subfolder: "wai" }, { filename: "gibtsnicht.png", subfolder: "wai" }], "ziel");
    expect(r.moved).toBe(0);
    expect(r.failed).toHaveLength(2);
    expect(here("wai")).toEqual(["bild_00001_.png", "fremd_00001_.png"]);
  });

  it("geht nur im Server-Modus", async () => {
    process.env.SERVER_MODE = "";
    await expect(outputs.moveFiles([{ filename: "bild_00001_.png", subfolder: "wai" }], "x")).rejects.toThrow(/Server-Modus/);
    expect(await outputs.straySets()).toEqual([]);
    process.env.SERVER_MODE = "1";
  });
});
