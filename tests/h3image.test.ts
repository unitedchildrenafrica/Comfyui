import { describe, expect, it } from "vitest";
import { buildWorkflow, h3ImagePrompt, h3ImageRefs, h3ImageSize } from "@/lib/builders/h3image";
import { isRef, validateWorkflow, type ApiWorkflow } from "@/lib/builders/common";
import { defaultH3Settings } from "@/lib/defaults";
import { emptyBlocks } from "@/lib/h3prompt";
import { parseVideoBatch } from "@/lib/h3batch";
import type { H3Settings } from "@/lib/types";

const MODELS = {
  imageUnet: "minimax_h3_image_pruned_int8_convrot.safetensors",
  imageClip: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  imageVae: "minimax_h3_image_vae_fp16.safetensors",
};

function settings(over: Partial<H3Settings> = {}): H3Settings {
  return { ...defaultH3Settings(), still: true, stillEngine: "image", promptInput: "full", fullPrompt: "A woman in a red coat on a rainy street.", ...MODELS, ...over };
}

function refsOk(wf: ApiWorkflow) {
  expect(validateWorkflow(wf)).toEqual([]);
  for (const n of Object.values(wf)) for (const v of Object.values(n.inputs)) if (isRef(v)) expect(wf[v[0]]).toBeDefined();
}

describe("H3-Image builder", () => {
  it("ohne Refs: Text-zu-Bild, Größe direkt, ohne Prompt-Erweiterer", () => {
    const wf = buildWorkflow({ settings: settings({ clipName: "Clip 3" }), seed: 7 });
    refsOk(wf);
    expect(wf["14"]).toBeUndefined();
    expect(wf["23:15"]).toBeUndefined();
    expect(wf["23:16"]).toBeUndefined();
    expect(wf["23:5"].inputs).toMatchObject({ width: 2368, height: 1760, prompt: ["23:24", 0] });
    expect(wf["23:24"].inputs.value).toBe("A woman in a red coat on a rainy street.");
    expect(wf["23:1"].inputs.unet_name).toBe(MODELS.imageUnet);
    expect(wf["23:2"].inputs).toMatchObject({ clip_name: MODELS.imageClip, type: "minimax" });
    expect(wf["23:3"].inputs.vae_name).toBe(MODELS.imageVae);
    expect(wf["23:7"].inputs).toMatchObject({ seed: 7, steps: 6, cfg: 1 });
    expect(wf["9"].inputs.filename_prefix).toBe("thumbnail/%year%-%month%-%day%/Clip_3");
  });

  it("mit Prompt-Erweiterer: Text geht über Qwen 9B", () => {
    const wf = buildWorkflow({ settings: settings({ imagePe: true, imagePeModel: "qwen3.5_9b_w4a8_gptq.safetensors" }), seed: 3 });
    refsOk(wf);
    expect(wf["23:5"].inputs.prompt).toEqual(["23:26", 0]);
    expect(wf["23:16"].inputs.clip_name).toBe("qwen3.5_9b_w4a8_gptq.safetensors");
    expect(wf["23:15"].inputs["sampling_mode.seed"]).toBe(3);
  });

  it("mit Refs: Edit-Vorlage, nur Bilder als <Picture N> in Reihenfolge", () => {
    const s = settings({
      refs: [
        { kind: "image", filename: "a.png" },
        { kind: "audio", filename: "v.wav" },
        { kind: "image", filename: "b.png" },
      ],
    });
    expect(h3ImageRefs(s).map((r) => r.filename)).toEqual(["a.png", "b.png"]);
    const wf = buildWorkflow({ settings: s, seed: 1 });
    refsOk(wf);
    for (const id of ["45", "56", "48", "50", "62", "34", "35", "37", "41", "61"]) expect(wf[id]).toBeUndefined();
    expect(wf["9701"].inputs.image).toBe("a.png");
    expect(wf["9702"].inputs.image).toBe("b.png");
    expect(wf["9703"]).toBeUndefined();
    const cond = wf["32"].inputs;
    expect(cond["images.image_1"]).toEqual(["9901", 0]);
    expect(cond["images.image_2"]).toEqual(["9902", 0]);
    expect(cond).toMatchObject({ width: 2368, height: 1760, prompt: ["43", 0] });
    expect(wf["38"].inputs.seed).toBe(1);
    expect(wf["9"].inputs.images).toEqual(["42", 0]);
  });

  it("Refs mit Prompt-Erweiterer: der sieht alle Bilder", () => {
    const s = settings({ imagePe: true, imagePeModel: "qwen3.5_9b_w4a8_gptq.safetensors", refs: [{ kind: "image", filename: "a.png" }, { kind: "image", filename: "b.png" }] });
    const wf = buildWorkflow({ settings: s, seed: 1 });
    refsOk(wf);
    expect(wf["34"].inputs["images.image1"]).toEqual(["9901", 0]);
    expect(wf["34"].inputs["images.image2"]).toEqual(["9902", 0]);
    expect(wf["32"].inputs.prompt).toEqual(["44", 0]);
  });

  it("Größe: Seitenverhältnis der Video-Auflösung, Fläche in MP, 32-px-Raster", () => {
    expect(h3ImageSize({ width: 768, height: 768, imageMp: 16 })).toEqual({ width: 4096, height: 4096 });
    const wide = h3ImageSize({ width: 1376, height: 768, imageMp: 4 });
    expect(wide.width % 32).toBe(0);
    expect(wide.height % 32).toBe(0);
    expect(Math.abs((wide.width * wide.height) / (1024 * 1024) - 4)).toBeLessThan(0.1);
  });

  it("Director-Blöcke werden zur Bildbeschreibung (ohne Ton, ohne Dialog)", () => {
    const blocks = {
      ...emptyBlocks(),
      subject_definitions: "<Picture 1> is a tall woman.",
      summary: "She waits at a bus stop.",
      detailed_description: "She looks up. (S1) <d>[English] Finally.</d> Rain falls.",
      overall_soundscape: "Rain, no dialogue",
      non_diegetic_music: "N/A",
    };
    const text = h3ImagePrompt({ promptInput: "blocks", blocks, fullPrompt: "" });
    expect(text).toBe("<Picture 1> is a tall woman.\n\nShe waits at a bus stop.\n\nShe looks up. Rain falls.");
    expect(text).not.toContain("Rain, no dialogue");
  });

  it("Batch im Bild-Modus: freier Text und Blöcke gemischt, kein Ref-Limit des Directors", () => {
    const raw = "Clip 1\nA cat on a roof at night.\n---\nClip 2\nsummary:\nA dog runs.\n\ndetailed_description:\nThe dog jumps.";
    const r = parseVideoBatch(raw, { mode: "REF2VA", noDialogue: true, image: true });
    expect(r.errors).toEqual([]);
    expect(r.items.map((i) => i.name)).toEqual(["Clip 1", "Clip 2"]);
    expect(r.items[0].text).toBe("A cat on a roof at night.");
    expect(r.items[1].blocks?.summary).toBe("A dog runs.");
  });

  it("ohne Modell gibt es einen klaren Fehler", () => {
    expect(() => buildWorkflow({ settings: settings({ imageUnet: "" }), seed: 1 })).toThrow(/Modell/);
  });
});

describe("Thumbnail-Anleitung (docs/thumbnail-prompts.md)", () => {
  it("das Beispiel ergibt zwei Bilder mit Clip-Namen und Ref-Tab", async () => {
    const fs = await import("node:fs");
    const doc = fs.readFileSync("docs/thumbnail-prompts.md", "utf8");
    const example = doc.split("Beispiel:")[1].match(/```\n([\s\S]*?)\n```/)![1];
    const tabs = [[{ kind: "image" as const, filename: "a.png" }], [{ kind: "image" as const, filename: "b.png" }, { kind: "image" as const, filename: "c.png" }]];
    const r = parseVideoBatch(example, { mode: "REF2VA", noDialogue: true, image: true, tabs, defaultTab: 1 });
    expect(r.errors).toEqual([]);
    expect(r.items.map((i) => [i.name, i.refTab])).toEqual([
      ["Clip 12", 2],
      ["Clip 13", 1],
    ]);
    expect(r.items[0].text.startsWith("A cinematic photographic still")).toBe(true);
    // Clip 13 nutzt <Picture 2> – Tab 1 hat nur ein Bild → Hinweis
    expect(r.items[1].warnings.join(" ")).toMatch(/Picture 2/);
  });
});
