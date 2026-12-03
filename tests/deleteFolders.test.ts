import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "delfolders-"));
const out = path.join(root, "output");
const put = (rel: string, bytes = 10) => {
  mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  writeFileSync(path.join(out, rel), Buffer.alloc(bytes));
};
beforeAll(() => {
  process.env.DATA_DIR = path.join(root, "data");
  process.env.OUTPUT_DIR = out;
  put("wai/a.png");
  put("wai/b.png");
  put("wai/sub/c.png", 5);
  put("pony/d.png");
  put("anima/e.png");
  put("video/2026-11-30/f.mp4", 100);
  put("notiz.txt"); // keine Mediendatei
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Ordner-Übersicht", () => {
  it("zählt Dateien und Größe je Ordner (inkl. Unterordner) in einem Durchgang", async () => {
    const { folderStats } = await import("@/lib/server/zip");
    const s = await folderStats();
    expect(s.wai).toEqual({ files: 3, bytes: 25 });
    expect(s["wai/sub"]).toEqual({ files: 1, bytes: 5 });
    expect(s.video).toEqual({ files: 1, bytes: 100 });
    expect(s["video/2026-11-30"]).toEqual({ files: 1, bytes: 100 });
    expect(s.pony).toEqual({ files: 1, bytes: 10 });
  });
});

describe("Mehrere Ordner auf einmal löschen", () => {
  it("ungültige Angaben: kein Löschen", async () => {
    const { deleteFolders } = await import("@/lib/server/outputs");
    await expect(deleteFolders([])).rejects.toThrow();
    await expect(deleteFolders(["wai", "../x"])).rejects.toThrow();
    await expect(deleteFolders(["wai", ""])).rejects.toThrow(); // "" hieße: alles
    expect(existsSync(path.join(out, "wai/a.png"))).toBe(true);
  });

  it("löscht genau die gewählten Ordner, Unterordner nur einmal gezählt, Rest bleibt", async () => {
    const { deleteFolders } = await import("@/lib/server/outputs");
    const r = await deleteFolders(["wai", "wai/sub", "video/2026-11-30"]);
    expect(r).toEqual({ deleted: 4, failed: [], keptFavorites: 0, folders: 2 });
    expect(existsSync(path.join(out, "wai"))).toBe(false);
    expect(existsSync(path.join(out, "video/2026-11-30"))).toBe(false);
    expect(existsSync(path.join(out, "pony/d.png"))).toBe(true);
    expect(existsSync(path.join(out, "anima/e.png"))).toBe(true);
    expect(existsSync(path.join(out, "notiz.txt"))).toBe(true);
  });

  it("API: action delete-folders", async () => {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/files/route");
    const res = await POST(new NextRequest("http://x/api/files", { method: "POST", body: JSON.stringify({ action: "delete-folders", folders: ["pony", "anima"] }) }));
    expect(res.status).toBe(200);
    expect((await res.json()).deleted).toBe(2);
    expect(existsSync(path.join(out, "pony"))).toBe(false);
    const bad = await POST(new NextRequest("http://x/api/files", { method: "POST", body: JSON.stringify({ action: "delete-folders", folders: [] }) }));
    expect(bad.status).toBe(400);
  });

  it("API: Ordnerliste mit Zahlen", async () => {
    put("neu/x.png", 7);
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/zip/route");
    const r = await (await GET(new NextRequest("http://x/api/zip?list=1&stats=1"))).json();
    expect(r.folders).toContain("neu");
    expect(r.stats.neu).toEqual({ files: 1, bytes: 7 });
  });
});
