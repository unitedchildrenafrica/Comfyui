import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "wmzip-"));
const files = Array.from({ length: 20 }, (_, i) => ({ abs: path.join(root, `bild_${i}.png`), rel: `set/bild_${i}.png`, size: 10 }));

beforeAll(() => {
  mkdirSync(root, { recursive: true });
  for (const f of files) writeFileSync(f.abs, "x");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** „Wasserzeichen“ zum Testen: liefert 4 MB pro Bild und zählt mit */
function fakeApply() {
  let calls = 0;
  const apply = async () => {
    calls++;
    return { data: Buffer.alloc(4 * 1024 * 1024, calls % 251), ext: "png" };
  };
  return { apply, calls: () => calls };
}

const readAll = (s: NodeJS.ReadableStream) =>
  new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    s.on("data", (c: Buffer) => parts.push(c));
    s.on("end", () => resolve(Buffer.concat(parts)));
    s.on("error", reject);
  });

describe("ZIP mit Wasserzeichen", () => {
  it("liest niemand mit (langsames Handy), rechnet der Server nicht alle Bilder vorab", async () => {
    const { streamWatermarkZip } = await import("@/lib/server/watermarkZip");
    const f = fakeApply();
    const ac = new AbortController();
    const out = streamWatermarkZip(files, { signal: ac.signal, apply: f.apply });
    await new Promise((r) => setTimeout(r, 800));
    expect(f.calls()).toBeLessThanOrEqual(3);
    ac.abort();
    out.destroy();
  });

  it("wer liest, bekommt alle Bilder", async () => {
    const { streamWatermarkZip } = await import("@/lib/server/watermarkZip");
    const f = fakeApply();
    const zip = await readAll(streamWatermarkZip(files.slice(0, 5), { signal: new AbortController().signal, apply: f.apply }));
    expect(f.calls()).toBe(5);
    expect(zip.length).toBeGreaterThan(5 * 4 * 1024 * 1024);
  });

  it("fehlende Datei (z. B. gerade gelöscht): kein Hängen, Hinweis im ZIP", async () => {
    const { streamWatermarkZip } = await import("@/lib/server/watermarkZip");
    const list = [{ abs: path.join(root, "weg.mp4"), rel: "set/weg.mp4", size: 1 }, files[0]];
    const f = fakeApply();
    const zip = await Promise.race([
      readAll(streamWatermarkZip(list, { signal: new AbortController().signal, apply: f.apply })),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("hängt")), 5000)),
    ]);
    expect(zip.includes(Buffer.from("WASSERZEICHEN-FEHLER.txt"))).toBe(true);
    expect(zip.includes(Buffer.from("set/weg.mp4"))).toBe(true); // im Fehlertext
  });

  it("Abbruch: rechnet danach nicht weiter", async () => {
    const { streamWatermarkZip } = await import("@/lib/server/watermarkZip");
    const f = fakeApply();
    const ac = new AbortController();
    const out = streamWatermarkZip(files, { signal: ac.signal, apply: f.apply });
    out.on("data", () => {});
    out.on("error", () => {});
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    const at = f.calls();
    await new Promise((r) => setTimeout(r, 500));
    expect(f.calls()).toBeLessThanOrEqual(at + 1);
  });
});
