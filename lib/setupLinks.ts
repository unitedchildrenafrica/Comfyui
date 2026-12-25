// LoRAs, die pod/setup.sh fest herunterlädt. Erscheinen mit Link in der LoRA-Liste („Modelle“),
// damit wirklich alle LoRA-Links an einer Stelle stehen. tests/setupLinks.test.ts prüft, dass
// diese Liste zu setup.sh passt.

const CV = "https://civitai.red/api/download/models";

/** [Dateiname, Pfad hinter /api/download/models/] */
const SETUP_LORAS: [string, string][] = [
  // Krea-2-LoRAs, die das Setup nicht lädt, stehen in BUILTIN_MODEL_LINKS (lib/server/modelRegistry.ts)
  // Video (MiniMax H3)
  ["h3_realism_slider.safetensors", "3421124?fileId=3315156"],
  ["MysticXXXV4.safetensors", "3266628?fileId=3150341"],
  // Motion-LoRAs für „Bild animieren“ (H3), liegen in loras/MiniMaxH3 – siehe H3A_LORAS in lib/animateH3.ts
  ["H3_Slop_Twerk_LoRa_V0.2_epoch_6.safetensors", "3283175?fileId=3167429"],
  ["ass_jiggle_H3_i2v_v1.0.safetensors", "3255024?fileId=3138092"],
  ["breastplayjiggle_h3_v2.safetensors", "3278283?fileId=3162350"],
  ["MessyBlowjob_v1_H3.safetensors", "3399472?fileId=3289886"],
  ["thr0at_H3_AV_v2-000100.safetensors", "3399886?fileId=3290337"],
  ["IcySlap_v1.safetensors", "3290857?fileId=3175333"],
  ["h3_base_fingering_v1.1-6000.safetensors", "3342542?fileId=3229287"],
];

/**
 * LoRAs, die das Setup früher geladen hat. Neue Pods bekommen sie nicht mehr; der Link bleibt,
 * damit alte Bilder und Clips (z. B. „In HD neu erstellen“) sie bei Bedarf mit einem Tipp nachladen können.
 */
const FORMER_SETUP_LORAS: [string, string][] = [
  // Bilder
  ["incase_style.safetensors", "436219?fileId=356767"],
  ["expressiveH.safetensors", "382152?fileId=306661"],
  ["gothic_neon.safetensors", "398847?fileId=321669"],
  ["disney_princesses.safetensors", "244808?fileId=189513"],
  // Video
  ["VideoReasoning.safetensors", "3220766?fileId=3102749"],
  ["DoggyStyleLegUp.safetensors", "3303351?fileId=3190549"],
  ["CowGirlBehind.safetensors", "3311202?fileId=3196509"],
  ["AIOSEXLora.safetensors", "3268303?fileId=3152083"],
  ["POVDoggyStyle.safetensors", "3300169?fileId=3185098"],
  ["MalePenis.safetensors", "3247473?fileId=3130327"],
  ["MaleAnatomy.safetensors", "3250559?fileId=3133640"],
  ["CumOnFace.safetensors", "3202064?fileId=3083352"],
  ["FingeringSelf.safetensors", "3342542?fileId=3229287"],
];
export const FORMER_SETUP_LORA_LINKS: { filename: string; url: string }[] = FORMER_SETUP_LORAS.map(([filename, p]) => ({ filename, url: `${CV}/${p}` }));

const HF = "https://huggingface.co";

export const SETUP_LORA_LINKS: { filename: string; url: string }[] = [
  ...SETUP_LORAS.map(([filename, p]) => ({ filename, url: `${CV}/${p}` })),
  // Auf jedem Pod (KI Influencer): zwei für Krea 2, eine für H3
  { filename: "look_candid.safetensors", url: `${HF}/RunningHubAI/rh-candid-snapshot-realism-lora/resolve/main/krea2-s3lfie-r3alism-9.safetensors` },
  { filename: "inline-skin-lora-krea-2-raw.safetensors", url: `${HF}/inlineresearch/skin-lora-krea-2-raw/resolve/main/inline-skin-lora-krea-2-raw.safetensors` },
  { filename: "h3_realism_people.safetensors", url: `${HF}/fal/MiniMax-H3-Realism-People-LoRA/resolve/main/h3-realism-people-t2v-i2v-r2v.safetensors` },
  { filename: "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors", url: `${HF}/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors` },
  ...["minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors", "minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors"].map((filename) => ({
    filename,
    url: `${HF}/lightx2v/Minimax-h3-Turbo/resolve/main/${filename}`,
  })),
];
