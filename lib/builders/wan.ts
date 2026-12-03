import template from "@/workflows/WAN22_I2V.json";
import { ANIMATE_FPS, type AnimateSettings, activeWanLoras, animateFrames, animateSize, gifSize, stepSplit } from "../animate";
import { type ApiWorkflow, type Ref, assertValid, clone, node, removeNodes } from "./common";

export interface WanJobInput {
  settings: AnimateSettings;
  seed: number;
  /** fertiger filename_prefix, z. B. „animieren/2026-12-03/clip“ */
  prefix: string;
}

/**
 * Wan 2.2 I2V 14B mit 4-Step-Lightning: High-Noise-Modell macht die erste Hälfte der Schritte,
 * Low-Noise-Modell den Rest. Motion-LoRAs hängen als Kette hinter den Lightning-LoRAs
 * (Node 5 bzw. 6) und vor dem Shift (Node 7 bzw. 8).
 */
export function buildWorkflow({ settings: s, seed, prefix }: WanJobInput): ApiWorkflow {
  const wf = clone(template) as unknown as ApiWorkflow;

  node(wf, "9").inputs.text = s.prompt.trim();
  node(wf, "11").inputs.image = s.image;

  const { width, height } = animateSize(s.imageWidth, s.imageHeight, s.quality);
  Object.assign(node(wf, "12").inputs, { width, height, length: animateFrames(s.seconds) });

  const { total, split } = stepSplit(s.steps);
  Object.assign(node(wf, "13").inputs, { noise_seed: seed, steps: total, end_at_step: split });
  Object.assign(node(wf, "14").inputs, { steps: total, start_at_step: split });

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

  Object.assign(node(wf, "16").inputs, { filename_prefix: prefix, frame_rate: ANIMATE_FPS });
  if (s.gif) {
    Object.assign(node(wf, "17").inputs, gifSize(width, height));
    Object.assign(node(wf, "18").inputs, { filename_prefix: prefix, frame_rate: ANIMATE_FPS });
  } else {
    removeNodes(wf, ["17", "18"]);
  }

  return assertValid(wf);
}
