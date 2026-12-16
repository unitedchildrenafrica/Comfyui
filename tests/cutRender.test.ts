import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CutTask } from "@/lib/server/cuts";

// Setzt echte Clips mit ffmpeg zusammen. Ohne ffmpeg (z. B. im Release-Build) wird übersprungen.
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

const probe = (file: string) =>
  JSON.parse(execFileSync("ffprobe", ["-v", "error", "-of", "json", "-show_streams", "-show_format", file], { encoding: "utf8" })) as {
    streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string }[];
    format: { duration: string };
  };

describe.skipIf(!hasFfmpeg)("Schnitt zusammensetzen (ffmpeg)", () => {
  let root = "";
  let cuts: typeof import("@/lib/server/cuts");
  const env = { ...process.env };

  const make = (name: string, size: string, seconds: number, audio = true, rate = 24) => {
    const out = path.join(root, "output", "video", "t", name);
    const args = ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=${rate}:duration=${seconds}`];
    if (audio) args.push("-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`, "-ac", "2", "-c:a", "aac");
    args.push("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-shortest", out);
    execFileSync("ffmpeg", args);
  };
  const clip = (filename: string, over: Record<string, unknown> = {}) => ({ promptId: `p_${filename}`, filename, subfolder: "video/t", label: filename, start: 0, end: null, ...over });
  const finish = async (id: string): Promise<CutTask> => {
    for (let i = 0; i < 600; i++) {
      const t = cuts.taskOf(id);
      if (t && ["done", "error", "cancelled"].includes(t.phase)) return t;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("Export wurde nicht fertig");
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "cut-"));
    mkdirSync(path.join(root, "output", "video", "t"), { recursive: true });
    process.env.DATA_DIR = path.join(root, "data");
    process.env.OUTPUT_DIR = path.join(root, "output");
    process.env.COMFY_URL = "http://127.0.0.1:9";
    delete process.env.SERVER_MODE;
    make("a.mp4", "320x180", 1);
    make("b.mp4", "320x180", 2);
    make("hoch.mp4", "180x320", 1, false);
    make("schnell.mp4", "320x180", 1, true, 48);
    cuts = await import("@/lib/server/cuts");
  }, 60_000);

  afterAll(() => {
    process.env = env;
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("gleiches Format, nichts gekürzt → wird ohne Neu-Kodieren aneinandergehängt", async () => {
    const cut = await cuts.saveCut({ name: "Folge 1", clips: [clip("a.mp4"), clip("b.mp4"), clip("a.mp4")] });
    expect(cut.clips.map((c) => c.duration)).toEqual([1, 2, 1]);
    await cuts.startExport(cut.id);
    const t = await finish(cut.id);
    expect(t.error).toBeUndefined();
    expect(t.export).toMatchObject({ mode: "copy", subfolder: "schnitt", hd: false, clips: 3, width: 320, height: 180 });
    expect(t.export!.filename).toMatch(/^Folge_1_\d{8}-\d{6}\.mp4$/);
    const p = probe(path.join(root, "output", "schnitt", t.export!.filename));
    expect(Number(p.format.duration)).toBeGreaterThan(3.8);
    expect(Number(p.format.duration)).toBeLessThan(4.3);
    expect((await cuts.getCut(cut.id))!.exports).toHaveLength(1);
    expect(await cuts.cutExportFiles()).toEqual([expect.objectContaining({ subfolder: "schnitt", filename: t.export!.filename })]);
  }, 60_000);

  it("gekürzt, andere Größe, ohne Ton, andere Bildrate → alles ins Format des ersten Clips", async () => {
    const cut = await cuts.saveCut({ name: "Gemischt", clips: [clip("b.mp4", { start: 0.5, end: 1.5 }), clip("hoch.mp4"), clip("schnell.mp4"), clip("a.mp4", { start: 0.5 })] });
    await cuts.startExport(cut.id);
    const t = await finish(cut.id);
    expect(t.error).toBeUndefined();
    expect(t.export).toMatchObject({ mode: "encode", clips: 4, width: 320, height: 180 });
    const p = probe(path.join(root, "output", "schnitt", t.export!.filename));
    const v = p.streams.find((s) => s.codec_type === "video")!;
    expect([v.width, v.height, v.avg_frame_rate]).toEqual([320, 180, "24/1"]);
    expect(p.streams.some((s) => s.codec_type === "audio")).toBe(true);
    // 1 + 1 + 1 + 0,5 Sekunden
    expect(Number(p.format.duration)).toBeGreaterThan(3.3);
    expect(Number(p.format.duration)).toBeLessThan(3.8);

    // Reihenfolge ändern: die schon gerechneten Abschnitte werden wiederverwendet
    const cache = path.join(root, "data", "cut-cache");
    const before = readdirSync(cache).filter((n) => n.startsWith("seg_")).sort();
    expect(before).toHaveLength(4);
    await cuts.saveCut({ id: cut.id, clips: [...(await cuts.getCut(cut.id))!.clips].reverse() });
    await cuts.startExport(cut.id);
    const t2 = await finish(cut.id);
    expect(t2.error).toBeUndefined();
    expect(readdirSync(cache).filter((n) => n.startsWith("seg_")).sort()).toEqual(before);
    expect((await cuts.getCut(cut.id))!.exports).toHaveLength(2);
  }, 120_000);

  it("fehlende Datei und leerer Schnitt werden klar gemeldet", async () => {
    const cut = await cuts.saveCut({ name: "Kaputt", clips: [clip("a.mp4"), clip("weg.mp4")] });
    await cuts.startExport(cut.id);
    const t = await finish(cut.id);
    expect(t.phase).toBe("error");
    expect(t.error).toContain("Clip 2");
    const empty = await cuts.saveCut({ name: "Leer" });
    await expect(cuts.startExport(empty.id)).rejects.toThrow("leer");
  }, 60_000);

  it("einzelne Clips: ungekürzte unverändert kopiert, gekürzte in eigener Größe neu kodiert, durchnummeriert", async () => {
    const before = await cuts.cutExportFiles();
    const cut = await cuts.saveCut({ name: "Für CapCut", clips: [clip("b.mp4"), clip("hoch.mp4", { start: 0.25, end: 0.75 }), clip("b.mp4", { start: 1 }), clip("a.mp4")] });
    await cuts.startExport(cut.id, { parts: true });
    const t = await finish(cut.id);
    expect(t.error).toBeUndefined();
    const exp = t.export!;
    expect(exp.filename).toMatch(/^Fur_CapCut_Clips_\d{8}-\d{6}$/);
    expect(exp.parts!.map((p) => p.filename)).toEqual(["01_b.mp4", "02_hoch.mp4", "03_b.mp4", "04_a.mp4"]);
    expect(exp).toMatchObject({ clips: 4, mode: "encode", hd: false, subfolder: "" });
    // außerhalb des Ausgabeordners: nichts davon landet in der Galerie
    const dir = path.join(root, "data", "cut-exports", exp.filename);
    expect(readdirSync(dir).sort()).toEqual(["01_b.mp4", "02_hoch.mp4", "03_b.mp4", "04_a.mp4"]);
    expect(await cuts.cutExportFiles()).toEqual(before);
    // ungekürzt = dieselben Bytes wie das Original
    expect(readFileSync(path.join(dir, "01_b.mp4")).equals(readFileSync(path.join(root, "output", "video", "t", "b.mp4")))).toBe(true);
    expect(readFileSync(path.join(dir, "04_a.mp4")).equals(readFileSync(path.join(root, "output", "video", "t", "a.mp4")))).toBe(true);
    // gekürzt: eigene Größe (hochkant bleibt hochkant), richtige Länge
    const hoch = probe(path.join(dir, "02_hoch.mp4"));
    expect(hoch.streams.find((x) => x.codec_type === "video")).toMatchObject({ width: 180, height: 320 });
    expect(Number(hoch.format.duration)).toBeGreaterThan(0.4);
    expect(Number(hoch.format.duration)).toBeLessThan(0.65);
    const rest = probe(path.join(dir, "03_b.mp4"));
    expect(rest.streams.find((x) => x.codec_type === "video")).toMatchObject({ width: 320, height: 180 });
    expect(Number(rest.format.duration)).toBeGreaterThan(0.9);
    expect(Number(rest.format.duration)).toBeLessThan(1.15);
    expect(exp.seconds).toBeCloseTo(2 + 0.5 + 1 + 1, 1);
    expect(exp.bytes).toBe(exp.parts!.reduce((n, p) => n + p.bytes, 0));
    // kein halbfertiger Ordner übrig
    expect(readdirSync(path.join(root, "data", "cut-exports")).filter((n) => n.startsWith("."))).toEqual([]);

    // Dateien für Download und ZIP
    const set = await cuts.exportParts(cut.id, exp.promptId);
    expect(set!.name).toBe(exp.filename);
    expect(set!.files.map((f) => path.relative(dir, f.abs))).toEqual(["01_b.mp4", "02_hoch.mp4", "03_b.mp4", "04_a.mp4"]);
    expect(await cuts.exportParts(cut.id, "gibt-es-nicht")).toBeNull();
    expect(await cuts.exportParts("anderer", exp.promptId)).toBeNull();

    // fehlt eine Datei, fällt sie aus der Liste
    rmSync(path.join(dir, "01_b.mp4"));
    expect((await cuts.getCut(cut.id))!.exports[0].parts!.map((p) => p.filename)).toEqual(["02_hoch.mp4", "03_b.mp4", "04_a.mp4"]);

    // löschen räumt den Ordner weg; ein ganzes Video lässt sich so nicht löschen
    expect(await cuts.deleteExport(cut.id, exp.promptId)).toBe(true);
    expect(readdirSync(path.join(root, "data", "cut-exports"))).not.toContain(exp.filename);
    expect((await cuts.getCut(cut.id))!.exports).toEqual([]);
    expect(await cuts.deleteExport(cut.id, exp.promptId)).toBe(false);
  }, 60_000);

  it("Schnitt löschen nimmt seine einzeln exportierten Clips mit, das ganze Video bleibt", async () => {
    const cut = await cuts.saveCut({ name: "Weg", clips: [clip("a.mp4"), clip("a.mp4")] });
    await cuts.startExport(cut.id, { parts: true });
    const parts = (await finish(cut.id)).export!;
    await cuts.startExport(cut.id);
    const whole = (await finish(cut.id)).export!;
    expect((await cuts.getCut(cut.id))!.exports.map((e) => !!e.parts)).toEqual([false, true]);
    await cuts.deleteCut(cut.id);
    expect(readdirSync(path.join(root, "data", "cut-exports"))).not.toContain(parts.filename);
    expect(readdirSync(path.join(root, "output", "schnitt"))).toContain(whole.filename);
  }, 60_000);

  it("einzelne Clips, nichts gekürzt → nur kopiert", async () => {
    const cut = await cuts.saveCut({ name: "Roh", clips: [clip("a.mp4"), clip("schnell.mp4")] });
    await cuts.startExport(cut.id, { parts: true });
    const t = await finish(cut.id);
    expect(t.error).toBeUndefined();
    expect(t.export).toMatchObject({ mode: "copy", clips: 2 });
    expect(t.export!.parts!.map((p) => p.filename)).toEqual(["01_a.mp4", "02_schnell.mp4"]);
  }, 60_000);

  it("Vorschaubild für die Timeline: kleines JPEG, zwischengespeichert, auch hinter dem Clip-Ende", async () => {
    const file = await cuts.clipThumb("video/t", "b.mp4", 1);
    expect(file).toMatch(/th_[0-9a-f]+\.jpg$/);
    expect(readFileSync(file!).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(await cuts.clipThumb("video/t", "b.mp4", 1.04)).toBe(file);
    expect(await cuts.clipThumb("video/t", "b.mp4", 99)).toMatch(/\.jpg$/);
    expect(await cuts.clipThumb("video/t", "weg.mp4", 0)).toBeNull();
    expect(await cuts.clipThumb("../x", "b.mp4", 0)).toBeNull();
  }, 60_000);

  it("anhängen, HD-Stand ohne HD-Fassungen und löschen", async () => {
    const { cut, added } = await cuts.appendClips({ name: "Neu", clips: [clip("a.mp4")] });
    expect(added).toBe(1);
    const more = await cuts.appendClips({ id: cut.id, clips: [clip("a.mp4"), clip("b.mp4")] });
    expect(more.cut.clips).toHaveLength(3);
    expect(new Set(more.cut.clips.map((c) => c.key)).size).toBe(3);
    // einsortiert statt angehängt: „a“ landet vor „b“ und „hoch“, „b“ dazwischen
    const sorted = await cuts.appendClips({ name: "Sortiert", clips: [clip("hoch.mp4"), clip("b.mp4")] });
    expect(sorted.cut.clips.map((c) => c.filename)).toEqual(["b.mp4", "hoch.mp4"]);
    const again = await cuts.appendClips({ id: sorted.cut.id, clips: [clip("schnell.mp4"), clip("a.mp4"), clip("b.mp4")] });
    expect(again.cut.clips.map((c) => c.filename)).toEqual(["a.mp4", "b.mp4", "b.mp4", "hoch.mp4", "schnell.mp4"]);
    expect(new Set(again.cut.clips.map((c) => c.key)).size).toBe(5);
    await cuts.deleteCut(sorted.cut.id);
    // keine gespeicherten Einstellungen → der Clip bliebe im HD-Schnitt das Original
    const hd = await cuts.cutHdStates(more.cut);
    expect(hd.states.map((s) => s.state)).toEqual(["original", "original", "original"]);
    await cuts.deleteCut(cut.id);
    expect(await cuts.getCut(cut.id)).toBeNull();
  }, 60_000);
});
