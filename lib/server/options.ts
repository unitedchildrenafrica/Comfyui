import { classifyLora, type LoraUse } from "../loraKinds";
import { krea2StartupWarning } from "../krea2";
import { comboValues, comfyJson, getNodeInfo } from "./comfy";
import { withRole } from "./podLink";
import { getLoraOverrides } from "./loraKinds";
import { getModelLinks } from "./modelRegistry";
import { sortByDownload } from "../loraOrder";
import { H3_IMAGE_PE, H3_IMAGE_UNET, H3_IMAGE_VAE } from "../builders/h3image";

export const H3_REQUIRED_NODES = [
  "MiniMaxH3Director",
  "MiniMaxH3DirectorGuide",
  "DaSiWa_EnhancedVideoCombine",
  "DaSiWa_LTX2LoraLoader",
  "DaSiWa_SeedControl",
  "DaSiWaH3ContinuityAppend",
  "DaSiWaH3ContinuityPublish",
] as const;

export interface Options {
  checkpoints: string[];
  loras: string[];
  /** Bild / Video / beide pro LoRA, null = noch nicht zugeordnet */
  loraUse: Record<string, { use: LoraUse | null; auto: boolean }>;
  vaes: string[];
  upscalers: string[];
  samplers: string[];
  schedulers: string[];
  unets: string[];
  clips: string[];
  h3: {
    /** Video-Pod: DiT-Modelle, Text-Encoder, LoRAs (bei zwei Pods andere als auf dem Bild-Pod) */
    unets: string[];
    clips: string[];
    loras: string[];
    /** Upscale-Modelle auf dem Video-Pod (Bild-Modus: schärfen) */
    upscalers: string[];
    modes: string[];
    samplers: string[];
    schedulers: string[];
    missingNodes: string[];
    interpolationAvailable: boolean;
    livePreviewAvailable: boolean;
    /** Offizielles MiniMax-H3-Image auf dem Video-Pod (Bild-Modus) */
    image: {
      /** Nodes da (ComfyUI ≥ 0.45) und Modell + VAE heruntergeladen */
      available: boolean;
      /** Grund, falls nicht verfügbar */
      missing: string | null;
      unets: string[];
      clips: string[];
      vaes: string[];
      /** Prompt-Erweiterer (Qwen3.5 9B), leer = nicht da */
      peModels: string[];
    };
  };
  /** Erkennungsmodelle für den ADetailer, z. B. „bbox/face_yolov8m.pt“ */
  detectors: string[];
  available: {
    faceDetailer: boolean;
    shiftNode: "ModelSamplingAuraFlow" | "ModelSamplingSD3" | null;
  };
  /** Krea 2 (Bild-Pod) */
  krea2: {
    /** Werte von CLIPLoader.type – „krea2“ muss dabei sein */
    clipTypes: string[];
    modelOnlyLoras: boolean;
    /** Warnung, wenn ComfyUI mit SageAttention / --fast läuft (schwarze Bilder) */
    startupWarning: string | null;
  };
}

const IMAGE_NODES = [
  "CheckpointLoaderSimple",
  "LoraLoader",
  "VAELoader",
  "UpscaleModelLoader",
  "KSampler",
  "UNETLoader",
  "CLIPLoader",
  "FaceDetailer",
  "UltralyticsDetectorProvider",
  "ModelSamplingAuraFlow",
  "ModelSamplingSD3",
  "LoraLoaderModelOnly",
];
const VIDEO_NODES = [
  "UNETLoader",
  "CLIPLoader",
  "LoraLoader",
  "KSamplerSelect",
  "BasicScheduler",
  "FrameInterpolationModelLoader",
  "ModelPreviewOverrideKJ",
  "UpscaleModelLoader",
  "VAELoader",
  "MiniMaxH3ImageConditioning",
  "TextGenerateV2",
  ...H3_REQUIRED_NODES,
];

async function infos(names: string[]) {
  const list = await Promise.all(names.map((n) => getNodeInfo(n)));
  return Object.fromEntries(names.map((n, i) => [n, list[i]]));
}

/**
 * Alle Dropdown-Inhalte live aus /object_info (nie hart codiert). Bei zwei Pods kommen die Bild-
 * Listen vom Bild-Pod und die Video-Listen vom Video-Pod; bei einem Pod ist es derselbe.
 */
export async function getOptions(): Promise<Options> {
  const [info, vid, argv] = await Promise.all([
    withRole("bild", () => infos(IMAGE_NODES)),
    withRole("video", () => infos(VIDEO_NODES)),
    withRole("bild", () => comfyJson<{ system?: { argv?: unknown } }>("/system_stats", { timeoutMs: 5000 }))
      .then((s) => s.system?.argv)
      .catch(() => null),
  ]);
  const [overrides, links] = await Promise.all([getLoraOverrides(), getModelLinks().catch(() => ({}))]);
  // Zuletzt heruntergeladene LoRAs zuerst (Zeitpunkt aus der Link-Merkliste), der Rest alphabetisch
  const loras = sortByDownload(comboValues(info.LoraLoader, "lora_name"), Object.values(links));
  const videoLoras = sortByDownload(comboValues(vid.LoraLoader, "lora_name"), Object.values(links));
  const vidUnets = comboValues(vid.UNETLoader, "unet_name");
  const vidClips = comboValues(vid.CLIPLoader, "clip_name");
  const vidVaes = comboValues(vid.VAELoader, "vae_name");
  const imageUnets = vidUnets.filter((u) => H3_IMAGE_UNET.test(u));
  const imageVaes = vidVaes.filter((v) => H3_IMAGE_VAE.test(v));
  const imageMissing = !vid.MiniMaxH3ImageConditioning
    ? "ComfyUI auf dem Video-Pod ist zu alt (H3-Image braucht 0.45 oder neuer)"
    : !imageUnets.length || !imageVaes.length
      ? "MiniMax-H3-Image ist auf dem Video-Pod nicht heruntergeladen"
      : null;

  return {
    checkpoints: comboValues(info.CheckpointLoaderSimple, "ckpt_name"),
    loras,
    loraUse: Object.fromEntries([...new Set([...loras, ...videoLoras])].map((l) => [l, classifyLora(l, overrides)])),
    vaes: comboValues(info.VAELoader, "vae_name"),
    upscalers: comboValues(info.UpscaleModelLoader, "model_name"),
    samplers: comboValues(info.KSampler, "sampler_name"),
    schedulers: comboValues(info.KSampler, "scheduler"),
    unets: comboValues(info.UNETLoader, "unet_name"),
    clips: comboValues(info.CLIPLoader, "clip_name"),
    h3: {
      unets: vidUnets,
      clips: vidClips,
      loras: videoLoras,
      upscalers: comboValues(vid.UpscaleModelLoader, "model_name"),
      modes: comboValues(vid.MiniMaxH3Director, "mode"),
      samplers: comboValues(vid.KSamplerSelect, "sampler_name"),
      schedulers: comboValues(vid.BasicScheduler, "scheduler"),
      missingNodes: H3_REQUIRED_NODES.filter((n) => !vid[n]),
      interpolationAvailable: !!vid.FrameInterpolationModelLoader,
      livePreviewAvailable: !!vid.ModelPreviewOverrideKJ,
      image: {
        available: !imageMissing,
        missing: imageMissing,
        unets: imageUnets,
        clips: vidClips.filter((c) => /qwen3vl_32b/i.test(c)),
        vaes: imageVaes,
        peModels: vid.TextGenerateV2 ? vidClips.filter((c) => H3_IMAGE_PE.test(c)) : [],
      },
    },
    detectors: comboValues(info.UltralyticsDetectorProvider, "model_name"),
    available: {
      // braucht Impact Pack (FaceDetailer) und Impact Subpack (Erkennung)
      faceDetailer: !!info.FaceDetailer && !!info.UltralyticsDetectorProvider,
      shiftNode: info.ModelSamplingAuraFlow ? "ModelSamplingAuraFlow" : info.ModelSamplingSD3 ? "ModelSamplingSD3" : null,
    },
    krea2: {
      clipTypes: comboValues(info.CLIPLoader, "type"),
      modelOnlyLoras: !!info.LoraLoaderModelOnly,
      startupWarning: krea2StartupWarning(argv),
    },
  };
}
