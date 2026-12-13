import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HIRES_NODE, buildWorkflow } from "@/lib/builders/h3";
import { defaultH3Settings } from "@/lib/defaults";
import { HD_UPSCALER, HD_UPSCALE_NODE, cleanHdShort, hdPlan, hdPods, hdScale, hdSettings, hdSize, isHdFolder, pickUpscaleModel, scaledSize } from "@/lib/hd";
import type { PodInfo } from "@/lib/podRoles";
import { jobFolder } from "@/lib/restore";
import type { H3Settings, JobRecord } from "@/lib/types";

const job = (over: Partial<JobRecord> & { s?: Partial<H3Settings> } = {}): JobRecord => {
  const { s, ...rest } = over;
  return {
    promptId: "p1",
    kind: "video",
    generator: "h3",
    settings: { ...defaultH3Settings(), width: 1344, height: 768, seed: null, clipName: "Clip_7", blocks: { ...defaultH3Settings().blocks, summary: "A test." }, ...s },
    seed: 4242,
    label: "Clip_7",
    createdAt: 1,
    ...rest,
  };
};

describe("In HD neu erstellen", () => {
  it("Zielgröße: kurze Kante 1088, Seitenverhältnis bleibt, 32er-Raster", () => {
    expect(hdSize(1344, 768, 1088)).toEqual({ width: 1920, height: 1088 });
    expect(hdSize(768, 1344, 1088)).toEqual({ width: 1088, height: 1920 });
    expect(hdSize(1024, 768, 1088)).toEqual({ width: 1440, height: 1088 });
    expect(hdSize(768, 1024, 1088)).toEqual({ width: 1088, height: 1440 });
    expect(hdSize(1024, 1024, 1088)).toEqual({ width: 1088, height: 1088 });
    expect(hdSize(1344, 768, 960)).toEqual({ width: 1696, height: 960 });
    expect(cleanHdShort("abc")).toBe(1088);
    expect(cleanHdShort(1080)).toBe(1088); // aufs Raster
    expect(cleanHdShort(99999)).toBe(1536);
    expect(cleanHdShort(100)).toBe(768);
  });

  it("Faktor für die Hochskalier-Node trifft die Zielgröße – nicht auf der Rundungskante", () => {
    for (const [w, h] of [[1344, 768], [768, 1344], [1024, 768], [768, 1024], [1024, 1024], [864, 480], [1280, 720]]) {
      for (const short of [1088, 960, 864]) {
        const from = { width: w, height: h };
        const to = hdSize(w, h, short);
        if (to.width * to.height <= w * h) continue;
        const scale = hdScale(from, to);
        expect(scaledSize(from, scale), `${w}×${h} → ${short}`).toEqual(to);
        // auch mit kleinem Rechenfehler der Node noch dieselbe Größe
        expect(scaledSize(from, scale * (1 + 1e-6))).toEqual(to);
        expect(scaledSize(from, scale * (1 - 1e-6))).toEqual(to);
      }
    }
    // 1088/768 läge für 1344 fast genau auf der Rundungskante (59,5 Raster-Schritte) – der Faktor hält Abstand
    const s = hdScale({ width: 1344, height: 768 }, { width: 1920, height: 1088 });
    for (const [side, target] of [[1344, 60], [768, 34]]) expect(Math.abs((side * s) / 32 - target)).toBeLessThan(0.3);
  });

  it("Plan: nur H3-Videos, die kleiner als das Ziel sind", () => {
    const jobs = {
      a: job({ promptId: "a" }),
      b: job({ promptId: "b", label: "Hochkant", s: { width: 768, height: 1344 } }),
      still: job({ promptId: "still", kind: "image", s: { still: true } }),
      wan: { ...job({ promptId: "wan" }), generator: "wan" } as JobRecord,
      big: job({ promptId: "big", s: { width: 1920, height: 1088 } }),
      hd: job({ promptId: "hd", hd: { of: "a", method: "upscale", width: 1920, height: 1088 } }),
    };
    const plan = hdPlan(["a", "b", "a", "still", "wan", "big", "hd", "weg"], jobs, 1088);
    expect(plan.map((c) => c.promptId)).toEqual(["a", "b", "still", "wan", "big", "hd", "weg"]); // doppelte raus
    expect(plan[0]).toMatchObject({ from: { width: 1344, height: 768 }, to: { width: 1920, height: 1088 } });
    expect(plan[1].to).toEqual({ width: 1088, height: 1920 });
    expect(plan.slice(2).every((c) => c.skip)).toBe(true);
    expect(plan[4].skip).toMatch(/schon 1920×1088/);
    expect(plan[5].skip).toMatch(/HD-Fassung/);
    expect(plan[6].skip).toMatch(/keine Einstellungen/);
  });

  it("Einstellungen: Seed fest; nur „direct“ ändert die Auflösung", () => {
    const up = hdSettings(job(), 1088, "upscale");
    expect(up).toMatchObject({ width: 1344, height: 768, seed: 4242, clipName: "Clip_7" });
    const direct = hdSettings(job(), 1088, "direct");
    expect(direct).toMatchObject({ width: 1920, height: 1088, seed: 4242 });
  });

  it("Workflow: zweiter Durchgang zwischen Sampler und Decode, Ausgabe nach hd/", () => {
    const settings = hdSettings(job(), 1088, "upscale");
    const plain = buildWorkflow({ settings, seed: 4242 });
    const wf = buildWorkflow({ settings, seed: 4242, folder: "hd", hires: { scale: 1920 / 1344, upscaleModel: "up.safetensors", denoise: 0.2 } });
    const up = wf[HIRES_NODE];
    expect(up.class_type).toBe(HD_UPSCALE_NODE);
    expect(up.inputs).toMatchObject({ scale: 1920 / 1344, upscale_model: "up.safetensors", steps: 1, denoise: 0.2, seed: 4242 });
    // Latent kommt vom ersten Durchgang, Video- und Ton-Decode lesen das hochskalierte
    expect(up.inputs.latent).toEqual(plain["1512:2671"].inputs.samples);
    expect(wf["1512:2671"].inputs.samples).toEqual([HIRES_NODE, 0]);
    expect(wf["1512:2782"].inputs.samples).toEqual([HIRES_NODE, 0]);
    // erster Durchgang unverändert: gleiche Größe, gleicher Seed → derselbe Clip
    expect(wf["2730"].inputs.width).toBe(1344);
    expect(wf["2730"].inputs.height).toBe(768);
    expect(wf["2739"].inputs).toEqual(plain["2739"].inputs);
    expect(wf["2568"].inputs.filename_prefix).toBe("hd/%date:yyyy-MM-dd%/Clip_7");
    expect(plain["2568"].inputs.filename_prefix).toBe("video/%date:yyyy-MM-dd%/Clip_7");
    // jede Referenz zeigt auf eine vorhandene Node
    for (const n of Object.values(wf))
      for (const v of Object.values(n.inputs)) if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "number") expect(wf[v[0]], String(v[0])).toBeDefined();
    // ohne Clip-Namen: trotzdem nach hd/
    const noName = buildWorkflow({ settings: { ...settings, clipName: "" }, seed: 1, folder: "hd" });
    expect(noName["2568"].inputs.filename_prefix).toBe("hd/%date:yyyy-MM-dd%/%date:hhmmss%");
    expect(noName[HIRES_NODE]).toBeUndefined();
  });

  it("Upscaler: gelernter 2D zuerst, sonst interpolation; setup.sh lädt genau diese Datei", () => {
    expect(pickUpscaleModel(["interpolation"])).toBe("interpolation");
    expect(pickUpscaleModel(["interpolation", "x_3d_conv_v1.safetensors", "x_2d_conv_v1.safetensors"])).toBe("x_2d_conv_v1.safetensors");
    expect(pickUpscaleModel(["interpolation", "x_3d_conv_v1.safetensors"])).toBe("x_3d_conv_v1.safetensors");
    expect(pickUpscaleModel([])).toBe("interpolation");
    const sh = readFileSync(path.join(__dirname, "..", "pod", "setup.sh"), "utf8");
    expect(sh).toContain(HD_UPSCALER.url.replace("https://huggingface.co", "$HF"));
    expect(sh).toContain(`"$M/latent_upscale_models" ${HD_UPSCALER.filename}`);
  });

  it("Pods: Vorschlag ist ein Video-Pod ohne Aufgabe, sonst der Video-Pod", () => {
    const pod = (id: string, kind: PodInfo["kind"], at: number, pin: PodInfo["pin"] = null): PodInfo => ({ id, url: `https://${id}`, kind, pin, registeredAt: at, lastSeen: Date.now() });
    const a = pod("a", "video", 1);
    const b = pod("b", "video", 2);
    const img = pod("img", "bilder", 3);
    // zwei Video-Pods: der erste macht die Videos (und Bilder), der zweite ist frei
    expect(hdPods([a, b], { video: "a", bild: "a" })).toEqual({ pods: [{ id: "a", role: "video" }, { id: "b", role: null }], preferred: "b", imageOnly: [] });
    // Bilder-Pod kann keine Videos
    expect(hdPods([a, img], { video: "a", bild: "img" })).toEqual({ pods: [{ id: "a", role: "video" }], preferred: "a", imageOnly: [{ id: "img" }] });
    // „alles“-Pod macht Bilder → lieber der als der Video-Pod
    const all = pod("all", "alles", 2);
    expect(hdPods([a, all], { video: "a", bild: "all" }).preferred).toBe("all");
    expect(hdPods([], { video: null, bild: null })).toEqual({ pods: [], preferred: null, imageOnly: [] });
  });

  it("HD-Ordner und Job-Ordner", () => {
    expect(isHdFolder("hd")).toBe(true);
    expect(isHdFolder("hd/2026-12-13")).toBe(true);
    expect(isHdFolder("hdr")).toBe(false);
    expect(isHdFolder("video/hd")).toBe(false);
    expect(jobFolder(job())).toBe("video");
    expect(jobFolder(job({ hd: { of: "x", method: "direct", width: 1920, height: 1088 } }))).toBe("hd");
  });
});
