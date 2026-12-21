import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanMegaName } from "@/lib/mega";
import type { MegaTarget, UploadFile } from "@/lib/server/megaUploads";

const root = mkdtempSync(path.join(tmpdir(), "mega-"));
const src = path.join(root, "src");
let up: typeof import("@/lib/server/megaUploads");

/** Mega-Ordner im Speicher */
function fakeTarget(existing: string[] = [], opts: { gate?: Promise<void> } = {}) {
  const files = new Map<string, Buffer>(existing.map((n) => [n, Buffer.alloc(0)]));
  const target: MegaTarget = {
    has: (name) => files.has(name),
    async put(name, data, onBytes) {
      await opts.gate;
      const buf = Buffer.isBuffer(data) ? data : readFileSync(data.path);
      onBytes?.(buf.length);
      files.set(name, buf);
    },
    link: async () => "https://mega.nz/folder/abc#key",
  };
  return { target, files };
}
const file = (name: string, content = name): UploadFile => {
  writeFileSync(path.join(src, name), content);
  return { abs: path.join(src, name), name, size: Buffer.byteLength(content) };
};
const input = (files: UploadFile[], extra: Partial<{ name: string; wm: boolean }> = {}) => ({ name: "Ahri Set", targetId: "T1", targetPath: "Cloud / Customs", files, wm: false, ...extra });

beforeAll(async () => {
  process.env.DATA_DIR = path.join(root, "data");
  mkdirSync(src, { recursive: true });
  up = await import("@/lib/server/megaUploads");
});
beforeEach(async () => {
  await up.idle();
  rmSync(path.join(root, "data"), { recursive: true, force: true });
  up.resetMegaUploads();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Ordnernamen", () => {
  it("bereinigt Schrägstriche und Leerraum, lehnt Leeres ab", () => {
    expect(cleanMegaName("  Ahri – Halloween  ")).toBe("Ahri – Halloween");
    expect(cleanMegaName("a/b\\c")).toBe("a b c");
    expect(cleanMegaName(" / ")).toBeNull();
    expect(cleanMegaName("..")).toBeNull();
    expect(cleanMegaName("x".repeat(300))).toHaveLength(120);
  });
});

describe("Upload-Läufer", () => {
  it("lädt alle Dateien hoch und liefert danach den Link", async () => {
    const t = fakeTarget();
    const opened: unknown[] = [];
    const u = await up.startUpload(input([file("a.png"), file("b.mp4", "video!")]), { open: async (...a) => (opened.push(a), t.target) });
    expect(u).toMatchObject({ name: "Ahri Set", status: "queued", total: 2, done: 0, bytes: 11 });
    await up.idle();
    const [r] = await up.listUploads();
    expect(r).toMatchObject({ id: u.id, status: "done", done: 2, skipped: 0, failed: [], bytesDone: 11, link: "https://mega.nz/folder/abc#key" });
    expect(r.finishedAt).toBeGreaterThan(0);
    expect(opened).toEqual([["T1", "Ahri Set"]]);
    expect([...t.files.keys()]).toEqual(["a.png", "b.mp4"]);
    expect(t.files.get("b.mp4")?.toString()).toBe("video!");
  });

  it("überspringt, was im Mega-Ordner schon liegt (Fortsetzen)", async () => {
    const t = fakeTarget(["a.png"]);
    await up.startUpload(input([file("a.png"), file("b.png")]), { open: async () => t.target });
    await up.idle();
    expect((await up.listUploads())[0]).toMatchObject({ status: "done", done: 1, skipped: 1 });
    expect(t.files.get("a.png")?.length).toBe(0); // nicht überschrieben
  });

  it("fehlende Datei: Rest läuft weiter, die Datei steht unter fehlgeschlagen", async () => {
    const t = fakeTarget();
    const gone = file("weg.png");
    rmSync(gone.abs);
    await up.startUpload(input([file("a.png"), gone, file("c.png")]), { open: async () => t.target });
    await up.idle();
    const [r] = await up.listUploads();
    expect(r).toMatchObject({ status: "done", done: 2 });
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatch(/^weg\.png: /);
    expect(r.link).toBeTruthy();
  });

  it("nichts hochgeladen → Fehler, kein Link", async () => {
    const t = fakeTarget();
    const gone = file("weg.png");
    rmSync(gone.abs);
    await up.startUpload(input([gone]), { open: async () => t.target });
    await up.idle();
    const [r] = await up.listUploads();
    expect(r.status).toBe("error");
    expect(r.link).toBeUndefined();
  });

  it("Mega nicht erreichbar / nicht angemeldet → Fehler mit Meldung statt Hängen", async () => {
    await up.startUpload(input([file("a.png")]), {
      open: async () => {
        throw new Error("Nicht bei Mega angemeldet");
      },
    });
    await up.idle();
    expect((await up.listUploads())[0]).toMatchObject({ status: "error", error: "Nicht bei Mega angemeldet", done: 0 });
  });

  it("ungültige Eingaben", async () => {
    const t = fakeTarget();
    await expect(up.startUpload(input([file("a.png")], { name: " / " }), { open: async () => t.target })).rejects.toThrow(/Name/);
    await expect(up.startUpload(input([]), { open: async () => t.target })).rejects.toThrow(/leer/);
  });

  it("ein Upload zur Zeit; Abbrechen: wartender sofort, laufender nach den Dateien, die schon unterwegs sind", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const t1 = fakeTarget([], { gate });
    const t2 = fakeTarget();
    const a = await up.startUpload(input(Array.from({ length: 9 }, (_, i) => file(`a${i + 1}.png`)), { name: "A" }), { open: async () => t1.target });
    const b = await up.startUpload(input([file("b1.png")], { name: "B" }), { open: async () => t2.target });
    await new Promise((r) => setTimeout(r, 20));
    let list = await up.listUploads();
    expect(list.find((x) => x.id === a.id)?.status).toBe("running");
    expect(list.find((x) => x.id === b.id)?.status).toBe("queued");
    expect(await up.cancelUpload(b.id)).toBe(true);
    expect(await up.cancelUpload(a.id)).toBe(true);
    expect(await up.cancelUpload("gibtsnicht")).toBe(false);
    release();
    await up.idle();
    list = await up.listUploads();
    // was schon unterwegs war, wird noch fertig – der Rest startet nicht mehr
    expect(list.find((x) => x.id === a.id)).toMatchObject({ status: "cancelled", done: 4 });
    expect(list.find((x) => x.id === a.id)?.link).toBeUndefined();
    expect(list.find((x) => x.id === b.id)).toMatchObject({ status: "cancelled", done: 0 });
    expect([...t1.files.keys()].sort()).toEqual(["a1.png", "a2.png", "a3.png", "a4.png"]);
    expect(t2.files.size).toBe(0);
  });

  it("mehrere Dateien gleichzeitig (höchstens vier), Fortschritt und Zählung stimmen am Ende", async () => {
    let active = 0;
    let most = 0;
    const done: string[] = [];
    const target: MegaTarget = {
      has: () => false,
      async put(name, data, onBytes) {
        active++;
        most = Math.max(most, active);
        // erst ein Teil, dann ein Fehlversuch (wird wieder abgezogen), dann alles – wie ein Wiederholen in megajs
        const size = Buffer.isBuffer(data) ? data.length : data.size;
        onBytes?.(1);
        await new Promise((r) => setTimeout(r, 20));
        onBytes?.(-1);
        onBytes?.(size);
        if (name === "kaputt.png") {
          active--;
          throw new Error("Mega sagt nein");
        }
        done.push(name);
        active--;
      },
      link: async () => "https://mega.nz/folder/abc#key",
    };
    const files = [...Array.from({ length: 10 }, (_, i) => file(`bild_${i}.png`, "x".repeat(10 + i))), file("kaputt.png", "kaputt")];
    await up.startUpload(input(files), { open: async () => target });
    await up.idle();
    const [r] = await up.listUploads();
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
    expect(r).toMatchObject({ status: "done", done: 10, skipped: 0, failed: ["kaputt.png: Mega sagt nein"] });
    expect(r.bytesDone).toBe(r.bytes);
    expect(done.sort()).toEqual(files.slice(0, 10).map((f) => f.name).sort());
  });

  it("derselbe Dateiname zweimal im Set geht nur einmal hoch; ein fataler Fehler stoppt alles Weitere", async () => {
    const t = fakeTarget();
    const a = file("a.png");
    await up.startUpload(input([a, a, file("b.png")]), { open: async () => t.target });
    await up.idle();
    expect((await up.listUploads())[0]).toMatchObject({ status: "done", done: 2, skipped: 1 });

    up.resetMegaUploads();
    let started = 0;
    const full: MegaTarget = {
      has: () => false,
      async put() {
        started++;
        await new Promise((r) => setTimeout(r, 10));
        throw Object.assign(new Error("Mega-Speicher ist voll"), { fatal: true });
      },
      link: async () => "x",
    };
    await up.startUpload(input(Array.from({ length: 20 }, (_, i) => file(`voll_${i}.png`))), { open: async () => full });
    await up.idle();
    expect((await up.listUploads())[0]).toMatchObject({ status: "error", error: "Mega-Speicher ist voll", done: 0 });
    // nur was schon unterwegs war, nicht alle 20
    expect(started).toBeLessThanOrEqual(4);
  });

  it("Wasserzeichen: Bilder gehen durch apply, Videos unverändert; Fehler beim Wasserzeichen lädt das Bild nicht ohne hoch", async () => {
    const t = fakeTarget();
    await up.startUpload(input([file("a.png"), file("kaputt.png"), file("v.mp4")], { wm: true }), {
      open: async () => t.target,
      apply: async (abs) => {
        if (abs.endsWith("kaputt.png")) throw new Error("Bild nicht lesbar");
        return { data: Buffer.from("WZ") };
      },
    });
    await up.idle();
    const [r] = await up.listUploads();
    expect(r).toMatchObject({ status: "done", done: 2, wm: true });
    expect(r.failed).toEqual(["kaputt.png: Bild nicht lesbar"]);
    expect(t.files.get("a.png")?.toString()).toBe("WZ");
    expect(t.files.get("v.mp4")?.toString()).toBe("v.mp4");
    expect(t.files.has("kaputt.png")).toBe(false);
  });

  it("Verlauf überlebt den Neustart; was dabei lief, gilt als abgebrochen", async () => {
    const t = fakeTarget();
    await up.startUpload(input([file("a.png")]), { open: async () => t.target });
    await up.idle();
    await up.flushMegaUploads();
    const saved = JSON.parse(readFileSync(path.join(root, "data", "mega-uploads.json"), "utf8"));
    expect(saved).toHaveLength(1);
    saved.push({ ...saved[0], id: "alt", status: "running", link: undefined });
    writeFileSync(path.join(root, "data", "mega-uploads.json"), JSON.stringify(saved));
    up.resetMegaUploads();
    const list = await up.listUploads();
    expect(list.find((x) => x.id === "alt")).toMatchObject({ status: "cancelled" });
    expect(list.find((x) => x.id === "alt")?.error).toMatch(/neu gestartet/);
    expect(list.find((x) => x.id !== "alt")).toMatchObject({ status: "done" });
  });

  it("Entfernen aus dem Verlauf (nicht, solange er läuft); höchstens 50 Einträge", async () => {
    const t = fakeTarget();
    const f = file("a.png");
    for (let i = 0; i < 53; i++) await up.startUpload(input([f], { name: `Set ${i}` }), { open: async () => t.target });
    await up.idle();
    const list = await up.listUploads();
    expect(list).toHaveLength(50);
    expect(list[0].name).toBe("Set 52"); // neueste zuerst
    expect(await up.forgetUpload(list[0].id)).toBe(true);
    expect(await up.listUploads()).toHaveLength(49);

    let release = () => {};
    const slow = fakeTarget([], { gate: new Promise<void>((r) => (release = r)) });
    const run = await up.startUpload(input([file("b.png")], { name: "läuft" }), { open: async () => slow.target });
    await new Promise((r) => setTimeout(r, 20));
    expect(await up.forgetUpload(run.id)).toBe(false);
    release();
  });
});
