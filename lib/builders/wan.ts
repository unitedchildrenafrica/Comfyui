import template from "@/workflows/WAN22_I2V.json";
import { ANIMATE_FPS, MOTION_CFG, MOTION_STEPS, NAG_DEFAULT, NAG_MAX, QUIET_MOUTH_NEGATIVE, WAN_NAG_NODE, withQuietMouth, type AnimateSettings, activeWanLoras, animateFrames, animateSize, gifSize, stepSplit } from "../animate";
import { type ApiWorkflow, type Ref, assertValid, clone, node, removeNodes } from "./common";

export interface WanJobInput {
  settings: AnimateSettings;
  seed: number;
  /** fertiger filename_prefix, z. B. „animieren/2026-12-03/clip“ */
  prefix: string;
  /** RIFE-Modell auf dem Pod; ohne bleibt es bei 16 fps, auch wenn interpolate an ist */
  interpModel?: string | null;
  /** WanVideoNAG (KJNodes) vorhanden – ohne wirkt „Mund ruhig“ nur über den Prompt */
  nag?: boolean;
}

/**
 * Wan 2.2 I2V 14B mit 4-Step-Lightning: High-Noise-Modell macht die erste Hälfte der Schritte,
 * Low-Noise-Modell den Rest. Motion-LoRAs hängen als Kette hinter den Lightning-LoRAs
 * (Node 5 bzw. 6) und vor dem Shift (Node 7 bzw. 8).
 */
export function buildWorkflow({ settings: s, seed, prefix, interpModel, nag }: WanJobInput): ApiWorkflow {
  const wf = clone(template) as unknown as ApiWorkflow;

  node(wf, "9").inputs.text = s.quietMouth ? withQuietMouth(s.prompt) : s.prompt.trim();
  if (s.quietMouth) node(wf, "10").inputs.text = `${node(wf, "10").inputs.text}，${QUIET_MOUTH_NEGATIVE}`;
  node(wf, "11").inputs.image = s.image;

  const { width, height } = animateSize(s.imageWidth, s.imageHeight, s.quality);
  Object.assign(node(wf, "12").inputs, { width, height, length: animateFrames(s.seconds) });

  // „Mehr Bewegung“: MOTION_STEPS Schritte ohne Lightning davor; alle Sampler teilen sich einen Zeitplan
  const { total, split } = stepSplit(s.steps);
  const pre = s.moreMotion ? MOTION_STEPS : 0;
  const all = total + pre;
  Object.assign(node(wf, "13").inputs, { noise_seed: seed, steps: all, start_at_step: pre, end_at_step: pre + split });
  Object.assign(node(wf, "14").inputs, { steps: all, start_at_step: pre + split });

  // Motion-LoRA-Ketten: High hinter Node 5, Low hinter Node 6
  let high: Ref = ["5", 0];
  let low: Ref = ["6", 0];
  activeWanLoras(s.loras).forEach((l, i) => {
    if (l.high) {
      const id = `910${i}`;
      wf[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: { lora_name: l.high, strength_model: l.strength, model: high },
        _meta: { title: `Motion-LoRA ${i + 1} High` },
      };
      high = [id, 0];
    }
    if (l.low) {
      const id = `920${i}`;
      wf[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: { lora_name: l.low, strength_model: l.strength, model: low },
        _meta: { title: `Motion-LoRA ${i + 1} Low` },
      };
      low = [id, 0];
    }
  });
  node(wf, "7").inputs.model = high;
  node(wf, "8").inputs.model = low;

  // Mund ruhig: NAG macht den Negativ-Prompt (Node 10, mit Mund-Begriffen) auch bei CFG 1 wirksam
  if (s.quietMouth && nag) {
    const scale = Math.min(NAG_MAX, Math.max(0, Number(s.nagScale ?? NAG_DEFAULT)));
    for (const [id, shiftId, sampler, side] of [["9500", "7", "13", "High"], ["9501", "8", "14", "Low"]] as const) {
      wf[id] = {
        class_type: WAN_NAG_NODE,
        inputs: { model: [shiftId, 0], conditioning: ["10", 0], nag_scale: scale, nag_alpha: 0.25, nag_tau: 2.5, input_type: "default", inplace: false },
        _meta: { title: `NAG ${side}` },
      };
      node(wf, sampler).inputs.model = [id, 0];
    }
  }

  if (pre) {
    // High-Noise ohne Lightning: Motion-LoRAs direkt auf Node 1, eigener Shift, echtes CFG
    let raw: Ref = ["1", 0];
    activeWanLoras(s.loras).forEach((l, i) => {
      if (!l.high) return;
      const id = `930${i}`;
      wf[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: { lora_name: l.high, strength_model: l.strength, model: raw },
        _meta: { title: `Motion-LoRA ${i + 1} High (ohne Lightning)` },
      };
      raw = [id, 0];
    });
    wf["9310"] = { class_type: "ModelSamplingSD3", inputs: { ...node(wf, "7").inputs, model: raw }, _meta: { title: "Shift ohne Lightning" } };
    wf["9311"] = {
      class_type: "KSamplerAdvanced",
      inputs: {
        ...node(wf, "13").inputs,
        add_noise: "enable",
        cfg: MOTION_CFG,
        start_at_step: 0,
        end_at_step: pre,
        return_with_leftover_noise: "enable",
        model: ["9310", 0],
      },
      _meta: { title: "Mehr Bewegung (ohne Lightning)" },
    };
    Object.assign(node(wf, "13").inputs, { add_noise: "disable", latent_image: ["9311", 0] });
  }

  // RIFE ×2/×3: Zwischenbilder für MP4 und GIF
  let frames: Ref = ["15", 0];
  let fps = ANIMATE_FPS;
  if (s.interpolate && interpModel) {
    wf["9400"] = { class_type: "FrameInterpolationModelLoader", inputs: { model_name: interpModel }, _meta: { title: "RIFE laden" } };
    const mult = s.interpMultiplier === 3 ? 3 : 2;
    wf["9401"] = { class_type: "FrameInterpolate", inputs: { multiplier: mult, interp_model: ["9400", 0], images: frames }, _meta: { title: `RIFE ×${mult}` } };
    frames = ["9401", 0];
    fps = ANIMATE_FPS * mult;
  }
  node(wf, "16").inputs.images = frames;
  node(wf, "17").inputs.image = frames;

  Object.assign(node(wf, "16").inputs, { filename_prefix: prefix, frame_rate: fps });
  if (s.gif) {
    Object.assign(node(wf, "17").inputs, gifSize(width, height));
    Object.assign(node(wf, "18").inputs, { filename_prefix: prefix, frame_rate: fps });
  } else {
    removeNodes(wf, ["17", "18"]);
  }

  return assertValid(wf);
}
