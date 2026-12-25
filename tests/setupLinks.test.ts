import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_MODEL_LINKS } from "@/lib/server/modelRegistry";

// Jede LoRA, die pod/setup.sh lädt, muss mit gleichem Link in der LoRA-Liste stehen.
const sh = readFileSync(path.join(__dirname, "..", "pod", "setup.sh"), "utf8");
const CV = "https://civitai.red/api/download/models";

function setupLoras(): { filename: string; url: string }[] {
  const out: { filename: string; url: string }[] = [];
  // civ "436219?fileId=356767" "$M/loras" name
  for (const m of sh.matchAll(/^\s*civ "([^"]+)"\s+"\$M\/loras"\s+([^\s"$]\S*)/gm)) out.push({ filename: m[2], url: `${CV}/${m[1]}` });
  // Heredoc „name id fid“ zwischen <<'LORAS' und LORAS
  const block = sh.match(/<<'LORAS'\n([\s\S]*?)\nLORAS/);
  for (const line of block?.[1].split("\n") ?? []) {
    const [name, id, fid] = line.trim().split(/\s+/);
    if (name && id && fid) out.push({ filename: name, url: `${CV}/${id}?fileId=${fid}` });
  }
  // dl "$HF/…/loras/x.safetensors" \ "$M/loras" name
  for (const m of sh.matchAll(/dl "\$HF(\/[^"]+)"\s*\\?\s*"\$M\/loras"\s+(\S+)/g)) out.push({ filename: m[2], url: `https://huggingface.co${m[1]}` });
  return out;
}

describe("LoRA-Links aus dem Pod-Setup", () => {
  it("findet die LoRAs in setup.sh", () => {
    // Mystic XXX V4 + 7 Motion-LoRAs (H3), 3 Turbo-LoRAs, 4 LoRAs für jeden Pod
    expect(setupLoras()).toHaveLength(15);
  });

  it("jede Setup-LoRA steht mit Link in der Liste", () => {
    const byName = new Map(BUILTIN_MODEL_LINKS.map((l) => [l.filename, l]));
    for (const l of setupLoras()) {
      const b = byName.get(l.filename);
      expect(b, l.filename).toBeDefined();
      expect(b!.type).toBe("lora");
      // Krea-Links stehen ohne „?type=Model“ drin – gleicher Download
      expect(b!.url.replace(/\?type=Model$/, ""), l.filename).toBe(l.url.replace(/\?type=Model$/, ""));
    }
  });
});

describe("Was ein neuer Pod lädt (Wunsch vom 25.12.2026)", () => {
  // Nur Zeilen, die wirklich laden – Kommentare dürfen die Namen nennen
  const loads = sh.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

  it.each([
    ["AniVerse Pony", /aniverse|982480/i],
    ["Pony Diffusion", /ponyDiffusion|290640/i],
    ["Illu-Merge", /illu-?merge|1023901/i],
    ["Anima Turbo", /anima[-_]turbo|3497765/i],
    ["Bild-LoRAs", /incase_style|expressiveH|gothic_neon|disney_princesses|436219|382152|398847|244808/i],
    ["ungenutzter H3-Text-Encoder", /nvfp4_awq/i],
    ["10Eros-Max beta7 (nur für „Bild animieren“, bei Bedarf per Knopf)", /beta7/i],
    ["Wan", /\bwan2|umt5/i],
  ])("lädt nie: %s", (_name, re) => {
    expect(loads).not.toMatch(re);
  });

  it("vier LoRAs kommen auf jeden Pod, egal welcher Modus, und vor den großen Modellen", async () => {
    const start = loads.indexOf("LoRAs für jeden Pod");
    const firstMode = loads.indexOf("if want bilder; then\n  step");
    expect(start).toBeGreaterThan(0);
    expect(firstMode).toBeGreaterThan(start);
    const section = loads.slice(start, firstMode);
    expect(section).not.toMatch(/\bwant\b/);
    const names = [...section.matchAll(/"\$M\/loras"\s+(\S+\.safetensors)/g)].map((m) => m[1]);
    expect(names).toEqual(["look_candid.safetensors", "inline-skin-lora-krea-2-raw.safetensors", "h3_realism_people.safetensors", "h3_realism_slider.safetensors"]);
    // genau die Dateien, die Figuren und Reels im Bereich „KI Influencer“ benutzen
    const { BUILTIN_FIGURES, REEL_VIDEO_LORAS } = await import("@/lib/studio");
    const used = new Set([...BUILTIN_FIGURES.flatMap((f) => f.loras.slice(1).map((l) => l.file)), ...REEL_VIDEO_LORAS.map((l) => l.file)]);
    expect([...used].sort()).toEqual([...names].sort());
  });

  it("der Rest bleibt", () => {
    for (const f of [
      "wai_illustrious_v10.safetensors", "wai_illustrious_v17.safetensors", "nova3DCGXL_ilV90.safetensors", "anima-base-v1.0.safetensors", "qwen_3_06b_base.safetensors",
      "qwen_image_vae.safetensors", "lustify-v10-krea-turbo-fp8.safetensors", "4x_foolhardy_Remacri.pth", "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      "10Eros_Max_8stepTurbo_v1.0_ref2va_orthfix_int8.safetensors", "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors", "minimax_h3_video_vae_int8_convrot.safetensors",
    ])
      expect(loads, f).toContain(f);
  });

  it("mitgelieferte Presets zeigen nur auf Modelle, die der Pod auch hat", async () => {
    const { builtinPresets } = await import("@/lib/defaults");
    for (const [name, p] of Object.entries(builtinPresets())) {
      const model = p.generator === "wai" || p.generator === "pony" ? p.checkpoint : p.unet;
      expect(loads, name).toContain(model);
    }
  });
});

describe("Krea 2 auf neuen Pods", () => {
  it("lädt Lustify statt des Standard-Turbo-Modells und keine NSFW-LoRAs", () => {
    expect(sh).toMatch(/civ "3112728\?fileId=2997637"\s+"\$M\/diffusion_models"\s+lustify-v10-krea-turbo-fp8\.safetensors/);
    expect(sh).not.toMatch(/^\s*dl .*krea2_turbo_fp8_scaled/m);
    expect(sh).not.toMatch(/^\s*civ .*krea2_nsfw_v2/m);
    expect(sh).not.toMatch(/^\s*civ .*krea2_turbo_nsfw/m);
    // Text-Encoder und VAE von Krea 2 bleiben
    expect(sh).toMatch(/qwen3vl_4b_fp8_scaled\.safetensors/);
  });

  it("Lustify steht mit Link in der Merkliste (auf jedem Pod per Tipp nachladbar)", () => {
    const l = BUILTIN_MODEL_LINKS.find((x) => x.filename === "lustify-v10-krea-turbo-fp8.safetensors");
    expect(l).toMatchObject({ type: "unet", url: `${CV}/3112728?fileId=2997637` });
  });
});

describe("Altes Krea-Preset auf neuem Pod", () => {
  it("fehlt das gespeicherte UNet und Lustify ist da, wird Lustify genommen", async () => {
    const { kreaUnetFallback } = await import("@/lib/krea2");
    const avail = ["anima-base-v1.0.safetensors", "lustify-v10-krea-turbo-fp8.safetensors"];
    expect(kreaUnetFallback("krea2_turbo_fp8_scaled.safetensors", avail)).toBe("lustify-v10-krea-turbo-fp8.safetensors");
    // vorhanden → bleibt
    expect(kreaUnetFallback("anima-base-v1.0.safetensors", avail)).toBeNull();
    // Liste noch nicht geladen oder Lustify fehlt auch → nichts ändern
    expect(kreaUnetFallback("krea2_turbo_fp8_scaled.safetensors", [])).toBeNull();
    expect(kreaUnetFallback("krea2_turbo_fp8_scaled.safetensors", ["anima-base-v1.0.safetensors"])).toBeNull();
  });
});
