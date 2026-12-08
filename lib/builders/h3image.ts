import t2iTemplate from "@/workflows/MiniMaxH3Image_T2I.json";
import editTemplate from "@/workflows/MiniMaxH3Image_Edit.json";
import { parseH3Prompt, safeClipName } from "../h3prompt";
import type { H3Blocks, H3Settings } from "../types";
import { type ApiWorkflow, assertValid, clone, node, removeNodes } from "./common";

/**
 * MiniMax-H3-Image: offizielles Bildmodell der H3-Familie (Text-zu-Bild und Bild-Edit mit bis zu
 * 16 Referenzen als <Picture 1> …). Templates sind die API-Exporte der Comfy-Vorlagen
 * „MiniMax-H3-Image: Text to Image“ (Subgraph 23 → IDs „23:n“) und „… Image Edit“.
 * Braucht ComfyUI ≥ 0.45 (MiniMaxH3ImageConditioning, TextGenerateV2).
 * Destilliert: 6 Schritte, CFG 1, euler/simple, kein Negativ-Prompt.
 */
export const H3_IMAGE_MAX_REFS = 16;
/** Bildfläche in Megapixeln (1024² px). Laut Node auf ~4 MP abgestimmt, am besten bis ~16 MP. */
export const H3_IMAGE_MPS = [4, 8, 16] as const;
export const H3_IMAGE_DEFAULT_MP = 4;
/** Referenzbilder werden auf diese Fläche gebracht (wie die Character-Swap-Vorlage: 1 MP) */
const REF_MEGAPIXELS = 1;

export const H3_IMAGE_UNET = /minimax_h3_image/i;
export const H3_IMAGE_VAE = /h3_image_vae/i;
/** Text-Encoder: derselbe wie bei H3-Video (Qwen3-VL-32B), offizieller nvfp4 bevorzugt */
export const H3_IMAGE_CLIP = /qwen3vl_32b.*minimax_h3_nvfp4_awq/i;
/** Prompt-Erweiterer der Vorlagen */
export const H3_IMAGE_PE = /qwen3\.5_9b/i;

export interface H3ImageInput {
  settings: H3Settings;
  seed: number;
}

/** Größe aus dem Seitenverhältnis der Video-Auflösung und der gewählten Fläche, 32-px-Raster */
export function h3ImageSize(s: Pick<H3Settings, "width" | "height" | "imageMp">) {
  const mp = s.imageMp ?? H3_IMAGE_DEFAULT_MP;
  const ratio = s.width / s.height;
  const area = mp * 1024 * 1024;
  const r = (v: number) => Math.max(512, Math.round(v / 32) * 32);
  return { width: r(Math.sqrt(area * ratio)), height: r(Math.sqrt(area / ratio)) };
}

/** Dialog-Markup aus Video-Prompts entfernen – ein Bild spricht nicht */
function stripDialogue(text: string) {
  return text
    .replace(/<d>[\s\S]*?<\/d>/g, "")
    .replace(/\(S\d+\)\s*/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Aus Director-Blöcken eine Bildbeschreibung machen: Subjects, Summary und Beschreibung –
 * Retention, Soundscape und Musik gehören nicht ins Bild.
 */
export function imagePromptFromBlocks(b: H3Blocks) {
  return stripDialogue([b.subject_definitions, b.summary, b.detailed_description].map((x) => x.trim()).filter(Boolean).join("\n\n"));
}

/** Prompt für H3-Image: Blöcke → Bildbeschreibung, eingefügter Director-Prompt ebenso, sonst Text wie er ist */
export function h3ImagePrompt(s: Pick<H3Settings, "promptInput" | "blocks" | "fullPrompt">) {
  if (s.promptInput === "blocks") return imagePromptFromBlocks(s.blocks);
  const parsed = parseH3Prompt(s.fullPrompt);
  return parsed ? imagePromptFromBlocks(parsed) : stripDialogue(s.fullPrompt);
}

/** Nur Bilder zählen als Referenz (Audio/Video der Ref-Tabs werden ignoriert), höchstens 16 */
export function h3ImageRefs(s: Pick<H3Settings, "refs">) {
  return (s.refs ?? []).filter((r) => r.kind === "image" && r.filename).slice(0, H3_IMAGE_MAX_REFS);
}

export function buildWorkflow({ settings: s, seed }: H3ImageInput): ApiWorkflow {
  if (!s.imageUnet || !s.imageClip || !s.imageVae) throw new Error("H3-Image: Modell, Text-Encoder oder VAE fehlt");
  const prompt = h3ImagePrompt(s);
  if (!prompt) throw new Error("Prompt ist leer");
  const { width, height } = h3ImageSize(s);
  const refs = h3ImageRefs(s);
  const pe = !!s.imagePe && !!s.imagePeModel;
  const clip = safeClipName(s.clipName ?? "") || "bild";
  // SaveImage löst nur %year%/%month%/%day% serverseitig auf (%date:…% kann nur das ComfyUI-Frontend)
  const prefix = `thumbnail/%year%-%month%-%day%/${clip}`;

  if (!refs.length) {
    const wf = clone(t2iTemplate) as unknown as ApiWorkflow;
    // Größe direkt setzen statt über den ResolutionSelector
    removeNodes(wf, ["14", "23:18", "23:22"]);
    Object.assign(node(wf, "23:5").inputs, { width, height, prompt: pe ? ["23:26", 0] : ["23:24", 0] });
    node(wf, "23:24").inputs.value = prompt;
    if (pe) {
      node(wf, "23:16").inputs.clip_name = s.imagePeModel!;
      node(wf, "23:15").inputs["sampling_mode.seed"] = seed;
    } else removeNodes(wf, ["23:15", "23:16", "23:17", "23:19", "23:20", "23:26"]);
    node(wf, "23:1").inputs.unet_name = s.imageUnet;
    node(wf, "23:2").inputs.clip_name = s.imageClip;
    node(wf, "23:3").inputs.vae_name = s.imageVae;
    node(wf, "23:7").inputs.seed = seed;
    node(wf, "9").inputs.filename_prefix = prefix;
    return assertValid(wf);
  }

  const wf = clone(editTemplate) as unknown as ApiWorkflow;
  // Beispielbild, dessen Skalierung/Größenabfrage und den UI-Vergleich raus; Größe kommt aus den Einstellungen
  removeNodes(wf, ["45", "56", "48", "50", "62", "37", "41", "61"]);
  const cond = node(wf, "32").inputs;
  delete cond["images.image_1"];
  const peNode = node(wf, "34").inputs;
  delete peNode["images.image1"];
  refs.forEach((r, i) => {
    const n = String(i + 1).padStart(2, "0");
    wf[`97${n}`] = { class_type: "LoadImage", inputs: { image: r.filename } };
    wf[`98${n}`] = {
      class_type: "ResizeImageMaskNode",
      inputs: { resize_type: "scale total pixels", "resize_type.megapixels": REF_MEGAPIXELS, scale_method: "area", input: [`97${n}`, 0] },
    };
    wf[`99${n}`] = {
      class_type: "ResizeImageMaskNode",
      inputs: { resize_type: "scale to multiple", "resize_type.multiple": 32, scale_method: "area", input: [`98${n}`, 0] },
    };
    // Reihenfolge = <Picture 1>, <Picture 2> … (wie beim Video: nur Bilder, in Tab-Reihenfolge)
    cond[`images.image_${i + 1}`] = [`99${n}`, 0];
    peNode[`images.image${i + 1}`] = [`99${n}`, 0];
  });
  Object.assign(cond, { width, height, prompt: pe ? ["44", 0] : ["43", 0] });
  node(wf, "43").inputs.value = prompt;
  if (pe) {
    node(wf, "35").inputs.clip_name = s.imagePeModel!;
    peNode["sampling_mode.seed"] = seed;
  } else removeNodes(wf, ["34", "35", "36", "39", "40", "44"]);
  node(wf, "29").inputs.unet_name = s.imageUnet;
  node(wf, "30").inputs.clip_name = s.imageClip;
  node(wf, "31").inputs.vae_name = s.imageVae;
  node(wf, "38").inputs.seed = seed;
  node(wf, "9").inputs.filename_prefix = prefix;
  return assertValid(wf);
}
