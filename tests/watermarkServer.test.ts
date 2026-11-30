import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "wm-"));
const out = path.join(root, "out");
const imgPath = path.join(out, "bild.png");
const jpgPath = path.join(out, "bild.jpg");

async function pixel(buf: Buffer, x: number, y: number) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

beforeAll(async () => {
  Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out });
  mkdirSync(out, { recursive: true });
  await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 200, g: 20, b: 20 } } }).png().toFile(imgPath);
  await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 200, g: 20, b: 20 } } }).jpeg({ quality: 95 }).toFile(jpgPath);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const logo = (alpha = 1) => sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 255, g: 255, b: 255, alpha } } }).png().toBuffer();

describe("Wasserzeichen aufbringen", () => {
  it("ohne Logo: klare Meldung", async () => {
    const w = await import("@/lib/server/watermark");
    expect(await w.watermarkReady()).toBe(false);
    await expect(w.applyWatermark(imgPath)).rejects.toBeInstanceOf(w.WatermarkError);
  });

  it("legt das Logo an die richtige Stelle, Rest bleibt exakt gleich, PNG in voller Größe", async () => {
    const w = await import("@/lib/server/watermark");
    const name = await w.saveWatermarkFile("mein logo.png", await logo());
    // 10 % der längsten Seite (400) = 40 px → Logo 40×20, unten rechts, Versatz 5/5
    await w.saveWatermark({ file: name, size: "proportional", percent: 10, relativeTo: "longest", anchor: "bottom-right", offsetX: 5, offsetY: 5, opacity: 100 });
    expect(await w.watermarkReady()).toBe(true);
    const r = await w.applyWatermark(imgPath);
    expect(r.ext).toBe("png");
    const meta = await sharp(r.data).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", 400, 300]);
    expect(await pixel(r.data, 400 - 5 - 10, 300 - 5 - 5)).toEqual([255, 255, 255, 255]); // im Logo
    expect(await pixel(r.data, 10, 10)).toEqual([200, 20, 20, 255]); // unverändert
    expect(await pixel(r.data, 400 - 5 - 41, 300 - 5 - 5)).toEqual([200, 20, 20, 255]); // knapp daneben
  });

  it("Deckkraft 50 mischt, „Alphakanal nicht benutzen“ macht halbtransparente Logos deckend", async () => {
    const w = await import("@/lib/server/watermark");
    const half = await w.saveWatermarkFile("halb.png", await logo(0.5));
    await w.saveWatermark({ file: half, percent: 10, anchor: "bottom-right", opacity: 100, ignoreAlpha: false });
    const soft = await pixel((await w.applyWatermark(imgPath)).data, 400 - 15, 300 - 10);
    expect(soft[0]).toBeGreaterThan(215);
    expect(soft[0]).toBeLessThan(240);
    await w.saveWatermark({ file: half, percent: 10, anchor: "bottom-right", opacity: 100, ignoreAlpha: true });
    expect(await pixel((await w.applyWatermark(imgPath)).data, 400 - 15, 300 - 10)).toEqual([255, 255, 255, 255]);
    await w.saveWatermark({ file: half, percent: 10, anchor: "bottom-right", opacity: 50, ignoreAlpha: true });
    const mixed = await pixel((await w.applyWatermark(imgPath)).data, 400 - 15, 300 - 10);
    expect(mixed[1]).toBeGreaterThan(120);
    expect(mixed[1]).toBeLessThan(150);
  });

  it("JPG bleibt JPG, Gekachelt deckt das ganze Bild", async () => {
    const w = await import("@/lib/server/watermark");
    const name = await w.saveWatermarkFile("logo.png", await logo());
    await w.saveWatermark({ file: name, size: "tile", percent: 10, opacity: 100 });
    const r = await w.applyWatermark(jpgPath);
    expect(r.ext).toBe("jpg");
    expect((await sharp(r.data).metadata()).format).toBe("jpeg");
    const t = await w.applyWatermark(imgPath);
    expect(await pixel(t.data, 5, 5)).toEqual([255, 255, 255, 255]);
    expect(await pixel(t.data, 395, 295)).toEqual([255, 255, 255, 255]);
  });

  it("Upload: nur Bilder, keine Pfad-Tricks", async () => {
    const w = await import("@/lib/server/watermark");
    await expect(w.saveWatermarkFile("../x.png", await logo())).resolves.toMatch(/^[A-Za-z0-9_-]+\.png$/);
    await expect(w.saveWatermarkFile("x.exe", Buffer.from("MZ"))).rejects.toBeInstanceOf(w.WatermarkError);
    await expect(w.saveWatermarkFile("kaputt.png", Buffer.from("kein bild"))).rejects.toBeInstanceOf(w.WatermarkError);
  });
});

describe("Logo kaputt oder weg", () => {
  it("kaputte Logo-Datei → klare Wasserzeichen-Meldung statt Absturz", async () => {
    const w = await import("@/lib/server/watermark");
    const name = await w.saveWatermarkFile("logo.png", await logo());
    await w.saveWatermark({ file: name, size: "proportional", percent: 10, opacity: 100 });
    writeFileSync(w.watermarkFilePath(name)!, "kaputt");
    await expect(w.applyWatermark(imgPath)).rejects.toBeInstanceOf(w.WatermarkError);
  });

  it("Einzel-Download: Original mit Hinweis im Namen und Header statt Fehler 500", async () => {
    process.env.SERVER_MODE = "1";
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/view/route");
    const res = await GET(new NextRequest("http://x/api/view?filename=bild.png&subfolder=&type=output&download=1&wm=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-watermark")).toBe("none");
    expect(res.headers.get("content-disposition")).toContain("bild_OHNE-Wasserzeichen.png");
    delete process.env.SERVER_MODE;
  });
});

describe("Dateigröße", () => {
  it("Bild mit Wasserzeichen ist nicht größer als das Original (PNG bleibt verlustfrei)", async () => {
    const w = await import("@/lib/server/watermark");
    // KI-artiges Bild: weiche Verläufe + leichtes Rauschen, gespeichert wie ComfyUI (Pillow, gefiltert)
    const W = 768, H = 1152;
    const raw = Buffer.alloc(W * H * 3);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        const n = (rnd() - 0.5) * 12;
        raw[i] = Math.max(0, Math.min(255, 120 + 80 * (x / W) + n));
        raw[i + 1] = Math.max(0, Math.min(255, 90 + 100 * (y / H) + n));
        raw[i + 2] = Math.max(0, Math.min(255, 160 - 60 * (x / W) + n));
      }
    const src = path.join(out, "ki.png");
    await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 4, adaptiveFiltering: true }).toFile(src);
    const name = await w.saveWatermarkFile("logo.png", await logo());
    await w.saveWatermark({ file: name, size: "proportional", percent: 10, anchor: "bottom-right", opacity: 75, ignoreAlpha: false, enabled: true });
    const r = await w.applyWatermark(src);
    const { statSync } = await import("node:fs");
    expect(r.data.length).toBeLessThanOrEqual(statSync(src).size * 1.05);
  });
});
