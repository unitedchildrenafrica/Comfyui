import { mkdtempSync, existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  H3A_FOLDER,
  H3A_LORAS,
  H3A_PRESETS,
  applyH3APreset,
  defaultH3AnimateSettings,
  gifSize,
  h3aGifBytes,
  h3aGifSize,
  h3aOutSize,
  h3aPrompt,
  h3aSize,
  isH3Lora,
  toH3Settings,
} from "@/lib/animateH3";
import { GIF_NODE, GIF_SCALE_NODE, HIRES_NODE, SHIFT_NODE, buildWorkflow } from "@/lib/builders/h3";
import { HD_DENOISE, HD_UPSCALE_NODE, hdPlan, hdScale, scaledSize } from "@/lib/hd";
import { defaultH3Settings } from "@/lib/defaults";
import { classifyLora } from "@/lib/loraKinds";

const pod = { unet: "MiniMaxH3/10Eros_Max_h3_8stepTURBO_beta7_int8HQ.safetensors", textEncoder: "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors", livePreview: true };
const form = (patch = {}) => ({ ...defaultH3AnimateSettings(), image: "start.png", imageWidth: 896, imageHeight: 1152, prompt: "The adult woman twerks.", soundscape: "Soft skin sounds", ...patch });

describe("H3-I2V: Auflösung aus dem Startbild", () => {
  it("kurze Seite 768, beide Seiten durch 32 teilbar", () => {
    expect(h3aSize(896, 1152)).toEqual({ width: 768, height: 992 });
    expect(h3aSize(1152, 896)).toEqual({ width: 992, height: 768 });
    expect(h3aSize(1024, 1024)).toEqual({ width: 768, height: 768 });
    expect(h3aSize(1920, 1080)).toEqual({ width: 1376, height: 768 });
    for (const [w, h] of [[832, 1216], [1216, 832], [640, 480], [3000, 500], [500, 3000], [0, 0]]) {
      const s = h3aSize(w, h);
      expect(Math.min(s.width, s.height)).toBe(768);
      expect(s.width % 32).toBe(0);
      expect(s.height % 32).toBe(0);
      expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(1536);
    }
  });
});

describe("H3-I2V: Prompt", () => {
  it("setzt den H3-Rahmen mit <Picture 1> und hängt „kein Dialog“ an", () => {
    const p = h3aPrompt(form());
    expect(p).toContain("<Picture 1> (from [Shot 1]) is fully referenced.");
    expect(p).toContain("integrated_multimodal_description: [Shot 1] The adult woman twerks.");
    expect(p).toContain("overall_soundscape: Soft skin sounds. No dialogue, no speech, no voices.");
  });
  it("ohne Rahmen geht der Text 1:1 durch", () => {
    expect(h3aPrompt(form({ wrap: false, prompt: "  fertiger Prompt  " }))).toBe("fertiger Prompt");
  });
  it("hängt „kein Dialog“ nicht doppelt an", () => {
    const p = h3aPrompt(form({ soundscape: "Room tone. No dialogue, no speech, no voices." }));
    expect(p.match(/No dialogue/g)).toHaveLength(1);
  });
});

describe("H3-I2V: LoRAs und Presets", () => {
  it("bietet nur H3-LoRAs an", () => {
    expect(isH3Lora("MiniMaxH3/irgendwas.safetensors")).toBe(true);
    expect(isH3Lora("minimaxh3\\irgendwas.safetensors")).toBe(true);
    expect(isH3Lora("IcySlap_v1.safetensors")).toBe(true);
    expect(isH3Lora("MysticXXXV4.safetensors")).toBe(true);
    expect(isH3Lora("gothic_neon.safetensors")).toBe(false);
    expect(isH3Lora("wan/high_noise.safetensors")).toBe(false);
    expect(classifyLora("MiniMaxH3/neu.safetensors").use).toBe("video");
  });

  it("jedes Preset verweist auf bekannte LoRAs, Kombis mit gesenkter Stärke", () => {
    const keys = new Set(H3A_LORAS.map((l) => l.key));
    for (const p of H3A_PRESETS) for (const [k, str] of p.loras) {
      expect(keys.has(k), `${p.id}: ${k}`).toBe(true);
      expect(str).toBeGreaterThan(0);
      expect(str).toBeLessThanOrEqual(2);
    }
    expect(H3A_PRESETS.find((p) => p.id === "jiggle-twerk")!.loras.map(([k]) => k)).toEqual(["jiggle", "twerk"]);
    expect(H3A_PRESETS.find((p) => p.id === "blowjob-throat")!.loras.map(([k]) => k)).toEqual(["blowjob", "throat"]);
    // Fingern: Werte der Civitai-Seite (0.8 auf 10Eros-Max, kein Trigger); „Brüste kneten“ kommt ohne LoRA aus
    expect(H3A_PRESETS.find((p) => p.id === "finger")!.loras).toEqual([["finger", 0.8]]);
    expect(H3A_LORAS.find((l) => l.key === "finger")).toMatchObject({ filename: "h3_base_fingering_v1.1-6000.safetensors", trigger: "" });
    // Mystic XXX V4: vier Presets mit 1.0; der Pod führt die Datei flach oder unter dem Civitai-Namen
    for (const id of ["doggy", "missionary-pov", "vaginal", "anal"]) expect(H3A_PRESETS.find((p) => p.id === id)!.loras, id).toEqual([["mystic", 1]]);
    const doggy = H3A_PRESETS.find((p) => p.id === "doggy")!;
    expect(applyH3APreset(form({ prompt: "" }), doggy, ["MysticXXXV4.safetensors"]).loras[0].name).toBe("MysticXXXV4.safetensors");
    expect(applyH3APreset(form({ prompt: "" }), doggy, ["video/MysticXXX_MMH3-V4.safetensors"]).loras[0].name).toBe("video/MysticXXX_MMH3-V4.safetensors");
    expect(applyH3APreset(form({ prompt: "" }), doggy, []).loras[0].name).toBe("MysticXXXV4.safetensors");
    const grope = H3A_PRESETS.find((p) => p.id === "grope")!;
    expect(grope.loras).toEqual([]);
    const before = applyH3APreset(form({ prompt: "" }), H3A_PRESETS.find((p) => p.id === "twerk")!, []);
    expect(applyH3APreset(before, grope, [])).toMatchObject({ loras: [], prompt: grope.prompt, presetId: "grope" });
    // je LoRA ein eigenes Preset
    for (const l of H3A_LORAS) expect(H3A_PRESETS.some((p) => p.loras.length === 1 && p.loras[0][0] === l.key), l.key).toBe(true);
  });

  it("ein Tipp = LoRA + Stärke + Trigger im Prompt", () => {
    const throat = H3A_PRESETS.find((p) => p.id === "throat")!;
    const onPod = ["MiniMaxH3/thr0at_H3_AV_v2-000100.safetensors"];
    const a = applyH3APreset(defaultH3AnimateSettings(), throat, onPod);
    expect(a.loras).toEqual([{ name: "MiniMaxH3/thr0at_H3_AV_v2-000100.safetensors", strength: 1, enabled: true }]);
    expect(a.prompt).toContain("thr0at");
    expect(a.presetId).toBe("throat");
    // eigener Text bleibt, bekommt nur den Trigger davor
    const b = applyH3APreset({ ...defaultH3AnimateSettings(), prompt: "She looks up at him." }, throat, []);
    expect(b.prompt).toBe("thr0at. She looks up at him.");
    expect(b.loras[0].name).toBe(`${H3A_FOLDER}/thr0at_H3_AV_v2-000100.safetensors`);
    // Preset wechseln ersetzt einen unveränderten Preset-Prompt
    const c = applyH3APreset(a, H3A_PRESETS.find((p) => p.id === "twerk")!, onPod);
    expect(c.prompt).not.toContain("thr0at");
  });
});

describe("H3-I2V: Workflow", () => {
  const build = (patch = {}, podPatch = {}) => {
    const settings = toH3Settings(form(patch), { ...pod, ...podPatch });
    return { settings, wf: buildWorkflow({ settings, seed: 42 }) };
  };

  it("Director im Modus I2VA, Startbild als Slot 0, 24 fps", () => {
    const { wf, settings } = build({ seconds: 5 });
    const d = wf["2730"].inputs;
    expect(d.mode).toBe("I2VA");
    expect(d.duration).toBe(5);
    expect(d.frame_rate).toBe(24);
    expect([d.width, d.height]).toEqual([768, 992]);
    const items = JSON.parse(String(d.timeline_data)).items;
    expect(items).toEqual([expect.objectContaining({ type: "image", value: "start.png", slot: 0, enabled: true })]);
    expect(d.prompt).toBe(settings.fullPrompt);
    // ohne RIFE: Bilder direkt in die Video-Node, FPS nicht verdoppelt
    expect(wf["2568"].inputs.images).toEqual(["1512:2671", 0]);
    expect(wf["1512:2717"].inputs.expression).toBe("a");
    expect(String(wf["2568"].inputs.filename_prefix)).toMatch(/^animieren\/%date:yyyy-MM-dd%\/clip$/);
  });

  it("Turbo-Werte: 8 Schritte, Sigma-Shift 6/4 vor dem Guider, Scheduler am unverschobenen Modell", () => {
    const { wf } = build();
    expect(wf["1512:2590"].inputs).toMatchObject({ steps: 8, scheduler: "simple", model: ["2678", 0] });
    expect(wf[SHIFT_NODE]).toEqual({ class_type: "MiniMaxH3SigmaShift", inputs: { shift_video: 6, shift_audio: 4, model: ["2678", 0] } });
    expect(wf["2737"].inputs.model).toEqual([SHIFT_NODE, 0]);
    expect(wf["1512:2592"].inputs.model).toEqual(["2737", 0]);
    expect(wf["1512:2586"].inputs.unet_name).toBe(pod.unet);
    expect(wf["1512:2588"].inputs.unet_name).toBe(pod.unet);
  });

  it("ohne Vorschau hängt der Guider direkt am Shift; Shift aus = keine Node", () => {
    const a = build({}, { livePreview: false }).wf;
    expect(a["2737"]).toBeUndefined();
    expect(a["1512:2592"].inputs.model).toEqual([SHIFT_NODE, 0]);
    const b = build({ shift: false }).wf;
    expect(b[SHIFT_NODE]).toBeUndefined();
    expect(b["2737"].inputs.model).toEqual(["2678", 0]);
  });

  it("LoRAs: nur aktive mit Stärke im Stack, Rest „None“", () => {
    const { wf } = build({
      loras: [
        { name: "MiniMaxH3/ass_jiggle_H3_i2v_v1.0.safetensors", strength: 0.7, enabled: true },
        { name: "MiniMaxH3/IcySlap_v1.safetensors", strength: 1, enabled: false },
        { name: "MiniMaxH3/H3_Slop_Twerk_LoRa_V0.2_epoch_6.safetensors", strength: 0.75, enabled: true },
      ],
    });
    const slots = JSON.parse(String(wf["2678"].inputs.stack_data));
    expect(slots).toHaveLength(10);
    expect(slots.slice(0, 2)).toEqual([
      { on: true, lora: "MiniMaxH3/ass_jiggle_H3_i2v_v1.0.safetensors", str: 0.7, vs: 1, as: 1 },
      { on: true, lora: "MiniMaxH3/H3_Slop_Twerk_LoRa_V0.2_epoch_6.safetensors", str: 0.75, vs: 1, as: 1 },
    ]);
    expect(slots.slice(2).every((s: { lora: string }) => s.lora === "None")).toBe(true);
  });

  it("der bisherige REF2VA-Workflow bleibt unverändert (keine Shift-Node, Ordner video)", () => {
    const wf = buildWorkflow({ settings: { ...defaultH3Settings(), clipName: "Clip 1" }, seed: 1 });
    expect(wf[SHIFT_NODE]).toBeUndefined();
    expect(wf["2737"].inputs.model).toEqual(["2678", 0]);
    expect(wf["1512:2592"].inputs.model).toEqual(["2737", 0]);
    expect(String(wf["2568"].inputs.filename_prefix)).toMatch(/^video\//);
  });
});

describe("H3-I2V: GIF und 1080p", () => {
  const hiresFor = (f: ReturnType<typeof form>) => ({ scale: hdScale(h3aSize(f.imageWidth, f.imageHeight), h3aOutSize(f)), upscaleModel: "minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors", denoise: HD_DENOISE });

  it("1080p: kurze Seite 1088, der Faktor trifft die Zielgröße genau", () => {
    for (const [w, h] of [[896, 1152], [1152, 896], [1024, 1024], [1920, 1080], [832, 1216], [500, 3000]]) {
      const f = form({ imageWidth: w, imageHeight: h, hd: true });
      const from = h3aSize(w, h);
      const to = h3aOutSize(f);
      expect(Math.min(to.width, to.height)).toBe(1088);
      expect(to.width % 32).toBe(0);
      expect(to.height % 32).toBe(0);
      expect(scaledSize(from, hdScale(from, to))).toEqual(to);
    }
    expect(h3aOutSize(form({ hd: true }))).toEqual({ width: 1088, height: 1408 });
    expect(h3aOutSize(form())).toEqual({ width: 768, height: 992 });
  });

  it("GIF wie das Video: zweite Ausgabe ohne Verkleinern, gleicher Ordner, 24 fps, vor RIFE", () => {
    const wf = buildWorkflow({ settings: toH3Settings(form({ gif: true, gifSize: "full", interpolation: true }), pod), seed: 1 });
    expect(wf[GIF_SCALE_NODE]).toBeUndefined();
    expect(wf[GIF_NODE].class_type).toBe("VHS_VideoCombine");
    expect(wf[GIF_NODE].inputs).toMatchObject({ format: "image/gif", frame_rate: 24, images: ["1512:2671", 0], filename_prefix: "animieren/%year%-%month%-%day%/clip" });
    expect(wf["2568"].inputs.filename_prefix).toBe("animieren/%date:yyyy-MM-dd%/clip");
  });

  it("GIF klein: längere Seite 512; GIF aus: keine zusätzlichen Nodes", () => {
    const small = buildWorkflow({ settings: toH3Settings(form({ gif: true, gifSize: "small" }), pod), seed: 1 });
    expect(small[GIF_SCALE_NODE].inputs).toMatchObject({ width: 396, height: 512, image: ["1512:2671", 0] });
    expect(small[GIF_NODE].inputs.images).toEqual([GIF_SCALE_NODE, 0]);
    const off = buildWorkflow({ settings: toH3Settings(form({ gif: false }), pod), seed: 1 });
    expect(off[GIF_NODE]).toBeUndefined();
    expect(off[GIF_SCALE_NODE]).toBeUndefined();
    expect(h3aGifSize(form({ gif: false }))).toBeNull();
    // Standard ist das kleine GIF; ein unbekannter (alter) Wert zählt ebenfalls als klein
    expect(defaultH3AnimateSettings().gifSize).toBe("small");
    expect(h3aGifSize(form({ gifSize: "video" as never }))).toEqual({ width: 396, height: 512 });
  });

  it("1080p: Hochskalier-Durchgang zwischen Sampler und Decode, GIF aus den HD-Bildern", () => {
    const f = form({ hd: true, gif: true, gifSize: "full" });
    const settings = toH3Settings(f, { ...pod, hires: hiresFor(f) });
    // gerechnet wird weiter in der Grundgröße
    expect(settings).toMatchObject({ width: 768, height: 992 });
    const wf = buildWorkflow({ settings, seed: 1 });
    expect(wf[HIRES_NODE].class_type).toBe(HD_UPSCALE_NODE);
    expect(wf[HIRES_NODE].inputs).toMatchObject({ scale: settings.hires!.scale, denoise: HD_DENOISE });
    expect(wf["1512:2671"].inputs.samples).toEqual([HIRES_NODE, 0]);
    expect(wf[GIF_NODE].inputs.images).toEqual(["1512:2671", 0]);
    // ohne den Schalter kein zweiter Durchgang, auch wenn der Pod ihn könnte
    const plain = buildWorkflow({ settings: toH3Settings(form(), { ...pod, hires: hiresFor(f) }), seed: 1 });
    expect(plain[HIRES_NODE]).toBeUndefined();
  });

  it("ein 1080p-Clip wird von „In HD neu erstellen“ nicht noch einmal hochskaliert", () => {
    const f = form({ hd: true });
    const settings = toH3Settings(f, { ...pod, hires: hiresFor(f) });
    const job = { promptId: "a", generator: "h3", kind: "video", label: "clip", seed: 1, settings, createdAt: 0 } as never;
    expect(hdPlan(["a"], { a: job }, 1088)[0].skip).toMatch(/hochskaliert/);
  });

  it("schätzt die GIF-Größe: 1080p ist ein Vielfaches von „klein“", () => {
    const big = h3aGifBytes(form({ hd: true, gif: true, gifSize: "full", seconds: 5 }));
    const small = h3aGifBytes(form({ hd: true, gif: true, gifSize: "small", seconds: 5 }));
    expect(big).toBeGreaterThan(50e6);
    expect(small).toBeLessThan(15e6);
    expect(h3aGifBytes(form({ gif: false }))).toBe(0);
  });
});

describe("H3-I2V: Setup und Downloads", () => {
  it("pod/setup.sh lädt genau die Motion-LoRAs der App nach loras/MiniMaxH3, sonst nur Mystic XXX V4", () => {
    const sh = readFileSync(path.join(__dirname, "..", "pod", "setup.sh"), "utf8");
    const rows = sh.match(/<<'LORAS'\n([\s\S]*?)\nLORAS/)![1].split("\n").map((l) => l.trim().split(/\s+/));
    const motion = rows.filter((r) => r[3] === H3A_FOLDER);
    const line = (l: (typeof H3A_LORAS)[number]) => `${l.filename} ${l.url.split("/models/")[1]}`;
    expect(motion.map((r) => `${r[0]} ${r[1]}?fileId=${r[2]}`).sort()).toEqual(H3A_LORAS.filter((l) => l.folder === undefined).map(line).sort());
    // Mystic liegt direkt in loras/ – dieselbe Datei und derselbe Link wie in der App
    expect(rows.filter((r) => r[3] !== H3A_FOLDER).map((r) => `${r[0]} ${r[1]}?fileId=${r[2]}`)).toEqual(H3A_LORAS.filter((l) => l.folder === "").map(line));
    for (const l of H3A_LORAS) expect(l.url.startsWith("https://civitai.red/api/download/models/")).toBe(true);
  });

  it("lädt in den Unterordner und nicht doppelt, wenn die Datei schon flach liegt", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "h3a-"));
    process.env.MODELS_DIR = dir;
    const { cleanSubfolder, startDownload, cancelDownload } = await import("@/lib/server/downloads");
    expect(cleanSubfolder("MiniMaxH3")).toBe("MiniMaxH3");
    expect(cleanSubfolder("../x")).toBe("");
    expect(cleanSubfolder("a/b")).toBe("");
    expect(cleanSubfolder(undefined)).toBe("");

    mkdirSync(path.join(dir, "loras"), { recursive: true });
    writeFileSync(path.join(dir, "loras", "IcySlap_v1.safetensors"), "x");
    await expect(startDownload({ url: "https://example.invalid/a", type: "lora", filename: "IcySlap_v1.safetensors", subfolder: "MiniMaxH3" })).rejects.toThrow(/gibt es schon/);

    const job = await startDownload({ url: "https://example.invalid/b", type: "lora", filename: "neu.safetensors", subfolder: "MiniMaxH3" });
    expect(job.folder).toBe("loras/MiniMaxH3");
    expect(existsSync(path.join(dir, "loras", "MiniMaxH3"))).toBe(true);
    cancelDownload(job.id);
  });
});

describe("GIF-Größe", () => {
  it("längere Seite 512, gerade Zahlen, nie vergrößert", () => {
    expect(gifSize(832, 480)).toEqual({ width: 512, height: 296 });
    expect(gifSize(400, 300)).toEqual({ width: 400, height: 300 });
  });
});
