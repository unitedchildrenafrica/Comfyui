import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "megaroute-"));
let route: typeof import("@/app/api/mega/route");
let uploads: typeof import("@/lib/server/megaUploads");

const get = async (qs = "") => {
  const res = await route.GET(new NextRequest(`http://x/api/mega${qs}`));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const post = async (json: unknown) => {
  const res = await route.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

beforeAll(async () => {
  process.env.DATA_DIR = path.join(root, "data");
  process.env.OUTPUT_DIR = path.join(root, "output");
  process.env.MEGA_FAKE_DIR = path.join(root, "mega");
  const set = path.join(root, "data", "check", "ahri");
  mkdirSync(path.join(set, ".trash"), { recursive: true });
  writeFileSync(path.join(set, "bild_1.png"), "eins");
  writeFileSync(path.join(set, "bild_2.png"), "zwei");
  writeFileSync(path.join(set, "clip.mp4"), "video");
  writeFileSync(path.join(set, ".trash", "weg.png"), "aussortiert");
  route = await import("@/app/api/mega/route");
  uploads = await import("@/lib/server/megaUploads");
});
afterAll(() => {
  delete process.env.MEGA_FAKE_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("/api/mega", () => {
  it("ohne Anmeldung: Status sagt es, Ordner und Upload werden abgelehnt", async () => {
    expect((await get()).body).toMatchObject({ connected: false, email: null, uploads: [] });
    const f = await get("?folders=1");
    expect(f.status).toBe(400);
    expect(f.body.error).toMatch(/angemeldet/);
    const u = await post({ action: "upload", set: "ahri", name: "Ahri" });
    expect(u.status).toBe(400);
    expect(u.body.error).toMatch(/angemeldet/);
  });

  it("Anmelden: falsches Passwort → 400 mit Meldung, richtiges → verbunden", async () => {
    const bad = await post({ action: "login", email: "ich@example.com", password: "nein" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Passwort falsch/);
    expect((await post({ action: "login", email: "ich@example.com", password: "test" })).body).toEqual({ connected: true, email: "ich@example.com" });
  });

  it("Ordner anlegen, Set hochladen: Dateien ohne Papierkorb liegen im Ordner, Verlauf hat den Link", async () => {
    const made = await post({ action: "mkdir", parentId: "", name: "Customs" });
    expect(made.body.folder).toEqual({ id: "Customs", name: "Customs" });
    expect((await get("?folders=1&fresh=1")).body.folders).toEqual([{ id: "Customs", name: "Customs" }]);

    const start = await post({ action: "upload", set: "ahri", name: "Ahri – Halloween", targetId: "Customs", targetPath: "Cloud / Customs" });
    expect(start.status).toBe(200);
    expect(start.body.upload).toMatchObject({ name: "Ahri – Halloween", total: 3, targetPath: "Cloud / Customs" });
    await uploads.idle();
    expect(readdirSync(path.join(root, "mega/cloud/Customs/Ahri – Halloween")).sort()).toEqual(["bild_1.png", "bild_2.png", "clip.mp4"]);
    const { body } = await get();
    expect(body.uploads).toHaveLength(1);
    expect(body.uploads[0]).toMatchObject({ status: "done", done: 3, skipped: 0, failed: [] });
    expect(body.uploads[0].link).toMatch(/^https:\/\/mega\.nz\/folder\//);

    // nochmal: nichts doppelt
    await post({ action: "upload", set: "ahri", name: "Ahri – Halloween", targetId: "Customs", targetPath: "Cloud / Customs" });
    await uploads.idle();
    expect((await get()).body.uploads[0]).toMatchObject({ status: "done", done: 0, skipped: 3 });
  });

  it("Fehlerfälle: unbekanntes Set, Wasserzeichen nicht eingerichtet, unbekannte Aktion", async () => {
    for (const json of [{ action: "upload", set: "gibtsnicht" }, { action: "upload", set: "../x" }, { action: "upload", set: "ahri", wm: true }, { action: "quatsch" }]) {
      const r = await post(json);
      expect(r.status).toBe(400);
      expect(r.body.error).toBeTruthy();
    }
  });

  it("aus dem Verlauf entfernen, abmelden", async () => {
    const { body } = await get();
    expect((await post({ action: "forget", id: body.uploads[0].id })).body.ok).toBe(true);
    expect((await get()).body.uploads).toHaveLength(1);
    await post({ action: "logout" });
    expect((await get()).body.connected).toBe(false);
  });
});
