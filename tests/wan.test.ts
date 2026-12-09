import { describe, expect, it } from "vitest";
import { buildWorkflow } from "@/lib/builders/wan";
import { isRef, validateWorkflow, type ApiWorkflow } from "@/lib/builders/common";
import { animateFrames, animateSize, defaultAnimateSettings, gifSize, matchLoraFiles, pairedLora, parseTemplatesText, stepSplit, type AnimateSettings } from "@/lib/animate";
import { loraSearchQueries, sameFile } from "@/lib/loraSearch";

function refsOk(wf: ApiWorkflow) {
  expect(validateWorkflow(wf)).toEqual([]);
  for (const n of Object.values(wf)) {
    expect(n.class_type).toBeTruthy();
    for (const v of Object.values(n.inputs)) if (isRef(v)) expect(wf[v[0]]).toBeDefined();
  }
}

const base = (over: Partial<AnimateSettings> = {}): AnimateSettings => ({
  ...defaultAnimateSettings(),
  image: "start_abc.png",
  imageWidth: 768,
  imageHeight: 1152,
  prompt: "she waves at the camera",
  ...over,
});

describe("Wan-Builder", () => {
  it("setzt Bild, Prompt, Seed, Größe und Länge", () => {
    const wf = buildWorkflow({ settings: base({ quietMouth: false }), seed: 7, prefix: "animieren/2026-12-03/clip" });
    refsOk(wf);
    expect(wf["11"].inputs.image).toBe("start_abc.png");
    expect(wf["9"].inputs.text).toBe("she waves at the camera");
    expect(wf["13"].inputs.noise_seed).toBe(7);
    expect(wf["12"].inputs.length).toBe(81);
    // Hochformat bleibt Hochformat
    expect(wf["12"].inputs.width).toBeLessThan(wf["12"].inputs.height as number);
    expect(wf["16"].inputs.filename_prefix).toBe("animieren/2026-12-03/clip");
    expect(wf["18"].inputs.filename_prefix).toBe("animieren/2026-12-03/clip");
  });

  it("teilt die Schritte zwischen High und Low auf", () => {
    const wf = buildWorkflow({ settings: base({ steps: 6, moreMotion: false }), seed: 1, prefix: "a/b" });
    expect(wf["13"].inputs).toMatchObject({ steps: 6, start_at_step: 0, end_at_step: 3 });
    expect(wf["14"].inputs).toMatchObject({ steps: 6, start_at_step: 3 });
    expect(wf["14"].inputs.latent_image).toEqual(["13", 0]);
  });

  it("hängt Motion-LoRAs als Ketten vor den Shift", () => {
    const wf = buildWorkflow({
      settings: base({
        loras: [
          { high: "a_high.safetensors", low: "a_low.safetensors", strength: 0.8, enabled: true },
          { high: "", low: "b_low.safetensors", strength: 1, enabled: true },
          { high: "c_high.safetensors", low: "", strength: 1, enabled: false },
        ],
      }),
      seed: 1,
      prefix: "a/b",
    });
    refsOk(wf);
    expect(wf["9100"].inputs).toMatchObject({ lora_name: "a_high.safetensors", strength_model: 0.8, model: ["5", 0] });
    expect(wf["9200"].inputs).toMatchObject({ lora_name: "a_low.safetensors", model: ["6", 0] });
    expect(wf["9201"].inputs).toMatchObject({ lora_name: "b_low.safetensors", model: ["9200", 0] });
    expect(wf["9101"]).toBeUndefined();
    expect(wf["7"].inputs.model).toEqual(["9100", 0]);
    expect(wf["8"].inputs.model).toEqual(["9201", 0]);
    // ausgeschaltete LoRA taucht nicht auf
    expect(Object.values(wf).some((n) => n.inputs.lora_name === "c_high.safetensors")).toBe(false);
  });

  it("ohne LoRAs zeigt der Shift direkt auf die Lightning-LoRAs", () => {
    const wf = buildWorkflow({ settings: base(), seed: 1, prefix: "a/b" });
    expect(wf["7"].inputs.model).toEqual(["5", 0]);
    expect(wf["8"].inputs.model).toEqual(["6", 0]);
  });

  it("Mehr Bewegung: ein Schritt ohne Lightning (CFG 2) vor High und Low", () => {
    const wf = buildWorkflow({
      settings: base({ moreMotion: true, loras: [{ high: "a_high.safetensors", low: "a_low.safetensors", strength: 0.8, enabled: true }] }),
      seed: 9,
      prefix: "a/b",
    });
    refsOk(wf);
    // ohne Lightning: Motion-LoRA direkt auf dem High-Noise-Modell, eigener Shift
    expect(wf["9300"].inputs).toMatchObject({ lora_name: "a_high.safetensors", strength_model: 0.8, model: ["1", 0] });
    expect(wf["9310"].inputs).toMatchObject({ shift: 5, model: ["9300", 0] });
    expect(wf["9311"].inputs).toMatchObject({
      add_noise: "enable",
      noise_seed: 9,
      steps: 5,
      cfg: 2,
      start_at_step: 0,
      end_at_step: 1,
      return_with_leftover_noise: "enable",
      model: ["9310", 0],
      latent_image: ["12", 2],
    });
    // danach Lightning wie gewohnt, ohne neues Rauschen
    expect(wf["13"].inputs).toMatchObject({ add_noise: "disable", steps: 5, start_at_step: 1, end_at_step: 3, cfg: 1, latent_image: ["9311", 0] });
    expect(wf["14"].inputs).toMatchObject({ steps: 5, start_at_step: 3, latent_image: ["13", 0] });
  });

  it("ohne Mehr Bewegung bleibt es beim Zwei-Sampler-Workflow", () => {
    const wf = buildWorkflow({ settings: base({ moreMotion: false }), seed: 1, prefix: "a/b" });
    refsOk(wf);
    expect(wf["9311"]).toBeUndefined();
    expect(wf["13"].inputs).toMatchObject({ add_noise: "enable", steps: 4, start_at_step: 0, end_at_step: 2, latent_image: ["12", 2] });
  });

  it("Standard: Lightning 1022, kein Mehr-Bewegung-Sampler, RIFE ×2", () => {
    const wf = buildWorkflow({ settings: base(), seed: 1, prefix: "a/b", interpModel: "rife_v4.26.safetensors" });
    refsOk(wf);
    expect(wf["5"].inputs.lora_name).toBe("wan2.2_i2v_A14b_high_noise_lora_rank64_lightx2v_4step_1022.safetensors");
    expect(wf["6"].inputs.lora_name).toBe("wan2.2_i2v_A14b_low_noise_lora_rank64_lightx2v_4step_1022.safetensors");
    expect(wf["9311"]).toBeUndefined();
    expect(wf["9401"].inputs.multiplier).toBe(2);
    expect(wf["16"].inputs.frame_rate).toBe(32);
  });

  it("alte Jobs mit RIFE ×3 bleiben bei 48 fps", () => {
    const wf = buildWorkflow({ settings: base({ interpMultiplier: 3 }), seed: 1, prefix: "a/b", interpModel: "rife_v4.26.safetensors" });
    expect(wf["9401"].inputs.multiplier).toBe(3);
    expect(wf["16"].inputs.frame_rate).toBe(48);
  });

  it("Mund ruhig mit NAG: NAG-Nodes vor beiden Lightning-Samplern, Mund-Begriffe im Negativ-Prompt", () => {
    const wf = buildWorkflow({ settings: base({ quietMouth: true, nagScale: 15 }), seed: 1, prefix: "a/b", nag: true });
    refsOk(wf);
    expect(wf["9"].inputs.text).toBe("she waves at the camera. The lips stay gently closed and relaxed the whole time, calm steady breathing through the nose.");
    expect(wf["10"].inputs.text).toMatch(/，说话.*lip sync, open mouth$/);
    expect(wf["9500"]).toMatchObject({ class_type: "WanVideoNAG", inputs: { model: ["7", 0], conditioning: ["10", 0], nag_scale: 15, nag_alpha: 0.25, nag_tau: 2.5, input_type: "default", inplace: false } });
    expect(wf["9501"].inputs).toMatchObject({ model: ["8", 0], conditioning: ["10", 0] });
    expect(wf["13"].inputs.model).toEqual(["9500", 0]);
    expect(wf["14"].inputs.model).toEqual(["9501", 0]);
  });

  it("Mund ruhig mit NAG und Mehr Bewegung: der Vorab-Sampler bleibt ohne NAG", () => {
    const wf = buildWorkflow({ settings: base({ quietMouth: true, moreMotion: true }), seed: 1, prefix: "a/b", nag: true });
    refsOk(wf);
    expect(wf["9311"].inputs.model).toEqual(["9310", 0]);
    expect(wf["13"].inputs.model).toEqual(["9500", 0]);
  });

  it("Mund ruhig ohne NAG auf dem Pod: nur Prompt, Sampler direkt am Shift", () => {
    const wf = buildWorkflow({ settings: base({ quietMouth: true }), seed: 1, prefix: "a/b", nag: false });
    refsOk(wf);
    expect(wf["9500"]).toBeUndefined();
    expect(wf["13"].inputs.model).toEqual(["7", 0]);
    expect(wf["9"].inputs.text).toMatch(/lips stay gently closed/);
  });

  it("Mund ruhig aus: weder Satz noch Begriffe noch NAG", () => {
    const off = buildWorkflow({ settings: base({ quietMouth: false }), seed: 1, prefix: "a/b", nag: true });
    expect(off["9"].inputs.text).toBe("she waves at the camera");
    expect(off["10"].inputs.text).not.toMatch(/talking/);
    expect(off["9500"]).toBeUndefined();
  });

  it("RIFE ×2: Zwischenbilder für MP4 und GIF, 32 fps (alte Jobs ohne Faktor)", () => {
    const wf = buildWorkflow({ settings: base({ interpolate: true, interpMultiplier: undefined }), seed: 1, prefix: "a/b", interpModel: "rife_v4.26.safetensors" });
    refsOk(wf);
    expect(wf["9400"].inputs.model_name).toBe("rife_v4.26.safetensors");
    expect(wf["9401"].inputs).toMatchObject({ multiplier: 2, images: ["15", 0] });
    expect(wf["16"].inputs).toMatchObject({ images: ["9401", 0], frame_rate: 32 });
    expect(wf["17"].inputs.image).toEqual(["9401", 0]);
    expect(wf["18"].inputs.frame_rate).toBe(32);
  });

  it("ohne RIFE-Modell auf dem Pod bleibt es bei 16 fps", () => {
    for (const wf of [
      buildWorkflow({ settings: base({ interpolate: true }), seed: 1, prefix: "a/b", interpModel: null }),
      buildWorkflow({ settings: base({ interpolate: false }), seed: 1, prefix: "a/b", interpModel: "rife_v4.26.safetensors" }),
    ]) {
      refsOk(wf);
      expect(wf["9400"]).toBeUndefined();
      expect(wf["16"].inputs).toMatchObject({ images: ["15", 0], frame_rate: 16 });
    }
  });

  it("GIF aus: GIF-Nodes fallen weg", () => {
    const wf = buildWorkflow({ settings: base({ gif: false }), seed: 1, prefix: "a/b" });
    refsOk(wf);
    expect(wf["17"]).toBeUndefined();
    expect(wf["18"]).toBeUndefined();
    expect(wf["16"]).toBeDefined();
  });
});

describe("Animieren-Hilfen", () => {
  it("Größe: Vielfache von 16, Seitenverhältnis bleibt ungefähr", () => {
    const { width, height } = animateSize(1152, 768, "480p");
    expect(width % 16).toBe(0);
    expect(height % 16).toBe(0);
    expect(width / height).toBeCloseTo(1.5, 1);
    expect(animateSize(1024, 1024, "720p")).toEqual({ width: 960, height: 960 });
  });

  it("Frames: 4n+1 und begrenzt", () => {
    expect(animateFrames(5)).toBe(81);
    expect(animateFrames(1)).toBe(33);
    expect(animateFrames(99)).toBe(129);
    for (const s of [2, 3, 4, 5, 6, 7, 8]) expect((animateFrames(s) - 1) % 4).toBe(0);
  });

  it("GIF: längere Seite 512, gerade Zahlen", () => {
    expect(gifSize(832, 480)).toEqual({ width: 512, height: 296 });
    expect(gifSize(400, 300)).toEqual({ width: 400, height: 300 });
  });

  it("Schritte aufteilen", () => {
    expect(stepSplit(4)).toEqual({ total: 4, split: 2 });
    expect(stepSplit(5)).toEqual({ total: 5, split: 3 });
  });

  it("LoRA-Paar erraten", () => {
    const all = ["Twist_HIGH_v1.safetensors", "Twist_LOW_v1.safetensors", "wave-high.safetensors", "wave-low.safetensors"];
    expect(pairedLora("Twist_HIGH_v1.safetensors", all, "low")).toBe("Twist_LOW_v1.safetensors");
    expect(pairedLora("wave-low.safetensors", all, "high")).toBe("wave-high.safetensors");
    expect(pairedLora("solo.safetensors", all, "low")).toBe("");
  });
});

describe("Vorlagen einfügen", () => {
  it("liest einen JSON-Block mit Text drumherum", () => {
    const text = 'Hier deine Vorlage:\n```json\n{"name":"Winken","hint":"stehend, frontal","prompt":"she waves","seconds":4,"loras":[{"high":"w_HIGH.safetensors","low":"w_LOW.safetensors","strength":0.8,"url":"https://civitai.com/models/1"}]}\n```\nViel Spaß';
    const { templates, error } = parseTemplatesText(text);
    expect(error).toBeNull();
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({ name: "Winken", hint: "stehend, frontal", prompt: "she waves", seconds: 4 });
    expect(templates[0].loras![0]).toMatchObject({ high: "w_HIGH.safetensors", low: "w_LOW.safetensors", strength: 0.8, url: "https://civitai.com/models/1" });
  });

  it("liest Listen und { templates }", () => {
    expect(parseTemplatesText('[{"name":"a","prompt":"x"},{"name":"b","prompt":"y"}]').templates).toHaveLength(2);
    expect(parseTemplatesText('{"templates":[{"name":"a","prompt":"x"}]}').templates).toHaveLength(1);
  });

  it("verwirft leere LoRAs und unsichere Links", () => {
    const { templates } = parseTemplatesText('{"name":"a","prompt":"x","loras":[{"high":"","low":""},{"high":"h.safetensors","url":"javascript:alert(1)"}]}');
    expect(templates[0].loras).toHaveLength(1);
    expect(templates[0].loras![0].url).toBeUndefined();
  });

  it("meldet kaputtes JSON", () => {
    expect(parseTemplatesText("kein json").error).toBeTruthy();
    expect(parseTemplatesText('{"foo":1}').error).toMatch(/keine Vorlage/);
  });
});

describe("LoRA-Dateien zuordnen", () => {
  const files = [{ filename: "bounce_HighNoise-000005.safetensors" }, { filename: "bounce_LowNoise-000005.safetensors" }];
  it("exakter Name", () => {
    expect(matchLoraFiles([{ name: "BOUNCE_LowNoise-000005.safetensors", side: "low" }], files)[0].file?.filename).toBe("bounce_LowNoise-000005.safetensors");
  });
  it("falscher Name → nach High/Low", () => {
    const r = matchLoraFiles(
      [
        { name: "bounce_test_HighNoise-000005.safetensors", side: "high" },
        { name: "bounce_test_LowNoise-000005.safetensors", side: "low" },
      ],
      files,
    );
    expect(r.map((x) => x.file?.filename)).toEqual(["bounce_HighNoise-000005.safetensors", "bounce_LowNoise-000005.safetensors"]);
  });
  it("nur eine Datei → diese, mehrere unklare → null", () => {
    expect(matchLoraFiles([{ name: "x.safetensors", side: "low" }], [{ filename: "solo.safetensors" }])[0].file?.filename).toBe("solo.safetensors");
    expect(matchLoraFiles([{ name: "x.safetensors", side: "low" }], [{ filename: "a.safetensors" }, { filename: "b.safetensors" }])[0].file).toBeNull();
  });
});

describe("LoRA-Suche nach Dateinamen", () => {
  it("leitet kurze Suchbegriffe ab", () => {
    expect(loraSearchQueries("Bouncing_Breasts_Wan2.2_14B_I2V_HIGH_v1.0.safetensors")[0]).toBe("Bouncing Breasts");
    expect(loraSearchQueries("slop_twerk_HighNoise_merged3_7_v2.safetensors")[0]).toBe("slop twerk");
    expect(loraSearchQueries("2.2-I2V-Lo-SexyMove.safetensors")).toEqual(["SexyMove", "Sexy Move"]);
    expect(loraSearchQueries("wan2.2_14B_i2v_ahegao_irl_high_noise.safetensors")).toEqual(["ahegao"]);
    expect(loraSearchQueries("x.safetensors")).toEqual([]);
  });
  it("vergleicht Dateinamen ohne Groß/Klein", () => {
    expect(sameFile("A_b.safetensors", "a_B.safetensors")).toBe(true);
    expect(sameFile("a b.safetensors", "a_b.safetensors")).toBe(true);
  });
});
