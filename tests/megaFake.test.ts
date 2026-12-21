import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fakeMega } from "@/lib/server/megaFake";

const root = mkdtempSync(path.join(tmpdir(), "megafake-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Mega-Ersatz für Tests", () => {
  const mega = fakeMega(root);

  it("Anmelden (auch mit Zwei-Faktor), Abmelden", async () => {
    expect(await mega.status()).toEqual({ connected: false, email: null });
    await expect(mega.folders(null)).rejects.toThrow(/angemeldet/);
    await expect(mega.login("a@b.de", "falsch")).rejects.toThrow(/Passwort falsch/);
    await expect(mega.login("a@b.de", "2fa")).rejects.toThrow(/Zwei-Faktor/);
    await expect(mega.login("a@b.de", "2fa", "000000")).rejects.toThrow(/Code falsch/);
    await mega.login("A@B.de", "2fa", "123456");
    expect(await mega.status()).toEqual({ connected: true, email: "a@b.de" });
    await mega.logout();
    expect((await mega.status()).connected).toBe(false);
    await mega.login("a@b.de", "test");
  });

  it("Ordner anlegen und durchklicken", async () => {
    const customs = await mega.mkdir(null, "Customs");
    await mega.mkdir(customs.id, "2026-12");
    await mega.mkdir(null, "Anderes");
    expect(await mega.folders(null)).toEqual({ path: [{ id: "", name: "Cloud" }], folders: [{ id: "Anderes", name: "Anderes" }, { id: "Customs", name: "Customs" }] });
    expect(await mega.folders("Customs/2026-12")).toEqual({
      path: [{ id: "", name: "Cloud" }, { id: "Customs", name: "Customs" }, { id: "Customs/2026-12", name: "2026-12" }],
      folders: [],
    });
    await expect(mega.folders("gibtsnicht")).rejects.toThrow(/nicht gefunden/);
    await expect(mega.folders("../..")).rejects.toThrow(/nicht gefunden/);
    await expect(mega.mkdir(null, " / ")).rejects.toThrow(/Name/);
  });

  it("Zielordner öffnen legt ihn an bzw. benutzt ihn weiter; Dateien, Link", async () => {
    const src = path.join(root, "bild.png");
    writeFileSync(src, "PNG");
    const t = await mega.open("Customs", "Ahri Set");
    expect(t.has("bild.png")).toBe(false);
    let bytes = 0;
    await t.put("bild.png", { path: src, size: 3 }, (n) => (bytes += n));
    await t.put("wz.png", Buffer.from("WZ"));
    expect(bytes).toBe(3);
    expect(readFileSync(path.join(root, "cloud/Customs/Ahri Set/bild.png"), "utf8")).toBe("PNG");
    expect(existsSync(path.join(root, "cloud/Customs/Ahri Set/wz.png"))).toBe(true);
    const again = await mega.open("Customs", "Ahri Set");
    expect(again.has("bild.png")).toBe(true);
    expect(await again.link()).toMatch(/^https:\/\/mega\.nz\/folder\/.+#.+/);
  });
});
