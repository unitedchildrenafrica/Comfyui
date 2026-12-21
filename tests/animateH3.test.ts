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
  h3aPrompt,
  h3aSize,
  isH3Lora,
  toH3Settings,
} from "@/lib/animateH3";
import { SHIFT_NODE, buildWorkflow } from "@/lib/builders/h3";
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

describe("H3-I2V: Setup und Downloads", () => {
  it("pod/setup.sh lädt genau die Motion-LoRAs der App nach loras/MiniMaxH3, sonst nur Mystic XXX V4", () => {
    const sh = readFileSync(path.join(__dirname, "..", "pod", "setup.sh"), "utf8");
    const rows = sh.match(/<<'LORAS'\n([\s\S]*?)\nLORAS/)![1].split("\n").map((l) => l.trim().split(/\s+/));
    const motion = rows.filter((r) => r[3] === H3A_FOLDER);
    expect(motion.map((r) => `${r[0]} ${r[1]}?fileId=${r[2]}`).sort()).toEqual(H3A_LORAS.map((l) => `${l.filename} ${l.url.split("/models/")[1]}`).sort());
    expect(rows.filter((r) => r[3] !== H3A_FOLDER).map((r) => r[0])).toEqual(["MysticXXXV4.safetensors"]);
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
