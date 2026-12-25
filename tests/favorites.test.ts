import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "favs-"));
const out = path.join(root, "output");
beforeAll(() => {
  process.env.DATA_DIR = path.join(root, "data");
  process.env.OUTPUT_DIR = out;
  for (const [sub, name] of [
    ["wai", "a.png"],
    ["wai", "b.png"],
    ["video/2026-11-12", "Clip_1_00001.mp4"],
  ]) {
    mkdirSync(path.join(out, sub), { recursive: true });
    writeFileSync(path.join(out, sub, name), "x");
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const fav = (subfolder: string, filename: string, kind: "image" | "video" = "image") => ({
  filename,
  subfolder,
  type: "output",
  kind,
  promptId: "p",
  label: filename,
  timestamp: 1,
});

describe("Favoriten überleben das Löschen", () => {
  it("ganze Galerie löschen → Favoriten wandern in den Favoriten-Speicher", async () => {
    const { saveFavorites, getFavorites } = await import("@/lib/server/store");
    const { deleteFolder } = await import("@/lib/server/outputs");
    const { favoriteFileExists } = await import("@/lib/server/favStore");
    await saveFavorites([fav("wai", "a.png"), fav("video/2026-11-12", "Clip_1_00001.mp4", "video")]);

    const r = await deleteFolder("");
    expect(r.deleted).toBe(3);
    expect(r.keptFavorites).toBe(2);
    // aus der Galerie (Ausgabeordner) verschwunden …
    expect(existsSync(path.join(out, "wai", "a.png"))).toBe(false);
    expect(existsSync(path.join(out, "wai", "b.png"))).toBe(false);
    // … aber als Favorit gesichert
    expect(await favoriteFileExists("wai", "a.png")).toBe(true);
    expect(await favoriteFileExists("video/2026-11-12", "Clip_1_00001.mp4")).toBe(true);
    expect((await getFavorites()).map((f) => f.type)).toEqual(["favorite", "favorite"]);
  });

  it("alter Browser-Stand überschreibt den Speicher-Status nicht", async () => {
    const { saveFavorites } = await import("@/lib/server/store");
    const saved = await saveFavorites([fav("wai", "a.png"), fav("video/2026-11-12", "Clip_1_00001.mp4", "video")]);
    expect(saved.map((f) => f.type)).toEqual(["favorite", "favorite"]);
  });

  it("erst das Entfernen aus den Favoriten löscht endgültig", async () => {
    const { PUT } = await import("@/app/api/favorites/route");
    const { favoriteFileExists } = await import("@/lib/server/favStore");
    const req = new Request("http://x/api/favorites", { method: "PUT", body: JSON.stringify({ items: [fav("video/2026-11-12", "Clip_1_00001.mp4", "video")] }) });
    const res = await PUT(req as never);
    expect(res.status).toBe(200);
    expect(await favoriteFileExists("wai", "a.png")).toBe(false);
    expect(await favoriteFileExists("video/2026-11-12", "Clip_1_00001.mp4")).toBe(true);
  });
});

describe("Presets", () => {
  it("neue eingebaute Presets kommen einmal dazu, gelöschte nicht zurück", async () => {
    const { writeFileSync } = await import("node:fs");
    // Installation, die „Nova 3DCG“ noch nicht kennt und „WAI v17“ schon hatte
    writeFileSync(path.join(root, "data", "presets.json"), JSON.stringify({ "WAI v10": {}, Pony: { checkpoint: "ponyDiffusionV6XL.safetensors" } }));
    writeFileSync(path.join(root, "data", "presets-builtins-seen.json"), JSON.stringify(["WAI v10", "WAI v17", "Pony"]));
    const { getPresets, deletePreset } = await import("@/lib/server/store");
    const p = await getPresets();
    expect(p["Nova 3DCG"]?.checkpoint).toBe("nova3DCGXL_ilV90.safetensors");
    expect(p.Pony?.checkpoint).toBe("ponyDiffusionV6XL.safetensors"); // eigene Presets bleiben, auch wenn das Setup das Modell nicht mehr lädt
    expect(p["WAI v17"]).toBeUndefined(); // vom Nutzer gelöscht → bleibt weg
    await deletePreset("Nova 3DCG");
    expect((await getPresets())["Nova 3DCG"]).toBeUndefined();
  });

  it("Presets mit Anima Turbo v1.0 werden auf v1.2 umgestellt", async () => {
    const { writeFileSync } = await import("node:fs");
    const { getPresets } = await import("@/lib/server/store");
    const seen = Object.keys(await getPresets());
    writeFileSync(path.join(root, "data", "presets-builtins-seen.json"), JSON.stringify([...seen, "Anima Turbo"]));
    writeFileSync(
      path.join(root, "data", "presets.json"),
      JSON.stringify({ Alt: { unet: "anima_turboV10.safetensors", steps: 10, cfg: 1 }, Eigen: { unet: "anima_turboV10.safetensors", steps: 12 }, Base: { unet: "anima-base-v1.0.safetensors", steps: 25 } }),
    );
    const p = await getPresets();
    expect(p.Alt).toMatchObject({ unet: "anima-turbo-v1.2.safetensors", steps: 8 });
    expect(p.Eigen).toMatchObject({ unet: "anima-turbo-v1.2.safetensors", steps: 12 }); // eigene Schrittzahl bleibt
    expect(p.Base).toMatchObject({ unet: "anima-base-v1.0.safetensors", steps: 25 });
  });
});
