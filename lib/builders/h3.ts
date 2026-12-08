import template from "@/workflows/MiniMaxH3WF.json";
import { buildH3Prompt, safeClipName } from "../h3prompt";
import type { H3Settings } from "../types";
import { type ApiWorkflow, assertValid, clone, node, removeNodes } from "./common";

export interface H3JobInput {
  settings: H3Settings;
  seed: number;
}

export const H3_MAX_LORAS = 10;
export const H3_MAX_IMAGES = 9;
export const H3_MAX_AUDIO = 3;
export const H3_MAX_VIDEOS = 3;

export function h3PromptText(s: H3Settings): string {
  return s.promptInput === "blocks" && s.mode === "REF2VA" ? buildH3Prompt(s.blocks) : s.fullPrompt.trim();
}

/**
 * Timeline-Items im Schema von MiniMaxH3Director (ComfyUI-DaSiWa-Nodes,
 * nodes/nodes_minimax_h3_director.py): {type, value, slot, order, enabled}.
 * `value` ist ein Pfad relativ zum ComfyUI-input-Ordner. Sortiert wird nach Typ,
 * dann slot – daraus ergeben sich die Tags <Picture 1>, <Audio 1> … im Prompt.
 * In FL2VA ist slot 0 das erste und slot 1 das letzte Bild, in I2VA zählt nur slot 0.
 */
export function timelineItems(s: H3Settings) {
  const counters = { image: 0, audio: 0, video: 0 };
  return s.refs
    .filter((r) => r.filename)
    // Videos und Audio nutzt nur REF2VA; die anderen Modi nehmen ausschließlich Bilder
    .filter((r) => s.mode === "REF2VA" || r.kind === "image")
    .map((r, order) => {
      const item: Record<string, unknown> = {
        id: `pf_${r.kind}_${order}`,
        type: r.kind,
        value: r.filename,
        slot: counters[r.kind]++,
        order,
        enabled: true,
      };
      if (r.kind !== "image") {
        if (r.trimStart) item.trim_start = r.trimStart;
        if (r.trimEnd) item.trim_end = r.trimEnd;
      }
      // Video: als Bild, nur als Ton oder beides (DaSiWa „media_mode“)
      if (r.kind === "video") item.media_mode = r.mediaMode ?? "video";
      return item;
    });
}

/**
 * Bild-Modus (Thumbnails): H3 rechnet nur den kürzesten möglichen Take (der Director rundet auf
 * sein Frame-Raster, das ergibt 1 bzw. sehr wenige Bilder) – kein Clip, keine Bewegung. Die
 * Rechenzeit geht dafür in eine höhere Auflösung.
 */
export const H3_STILL_SECONDS = 0.1;
/** Bild-Modus: Faktoren für die Auflösung gegenüber der Video-Auflösung */
export const H3_STILL_SCALES = [1, 1.5, 2] as const;
/** Bild-Modus: Standard-Schärfer, falls auf dem Pod vorhanden */
export const H3_STILL_UPSCALER = "2x-AnimeSharpV4_RCAN.safetensors";

/** Bildgröße im Bild-Modus (32er-Raster wie H3) */
export function h3StillSize(s: Pick<H3Settings, "width" | "height" | "stillScale">) {
  const f = s.stillScale ?? 1.5;
  const r = (v: number) => Math.max(256, Math.round((v * f) / 32) * 32);
  return { width: r(s.width), height: r(s.height) };
}

export function buildWorkflow({ settings: input, seed }: H3JobInput): ApiWorkflow {
  const s = input.still ? { ...input, ...h3StillSize(input), duration: H3_STILL_SECONDS } : input;
  const wf = clone(template) as unknown as ApiWorkflow;
  const prompt = h3PromptText(s);

  // Wichtig: Der Director nimmt den Prompt aus builder_state. Ist der leer, holt er
  // sich resolved_prompt aus timeline_data (im Export = leeres Gerüst) – das
  // prompt-Widget allein würde ignoriert. Deshalb alle drei Stellen setzen und
  // den „simple“-Modus nutzen, der den Text 1:1 übernimmt.
  const builderState = {
    version: 2,
    mode: s.mode,
    duration: s.duration,
    prompt_mode: "simple",
    simple_prompt: prompt,
    ref: {
      subject_definitions: s.blocks.subject_definitions,
      summary: s.blocks.summary,
      retention_analysis: s.blocks.retention_analysis,
      detailed_description: s.blocks.detailed_description,
      soundscape: s.blocks.overall_soundscape,
      music: s.blocks.non_diegetic_music || "N/A",
    },
  };
  const director = node(wf, "2730").inputs;
  const timeline = JSON.parse(String(director.timeline_data));
  timeline.items = timelineItems(s);
  timeline.builder_state = builderState;
  timeline.resolved_prompt = prompt;
  Object.assign(director, {
    mode: s.mode,
    prompt,
    width: s.width,
    height: s.height,
    duration: s.duration,
    frame_rate: s.frameRate,
    builder_state: JSON.stringify(builderState),
    timeline_data: JSON.stringify(timeline),
  });

  Object.assign(node(wf, "2739").inputs, {
    seed_value: seed,
    seed_control_state: JSON.stringify({ mode: "fixed", last_seed: String(seed), recent: [String(seed)] }),
  });

  Object.assign(node(wf, "1512:2590").inputs, { steps: s.steps, scheduler: s.scheduler });
  node(wf, "1512:2598").inputs.sampler_name = s.sampler;
  node(wf, "1512:2586").inputs.unet_name = s.ditModel;
  node(wf, "1512:2588").inputs.unet_name = s.ditModel;
  node(wf, "1512:2587").inputs.clip_name = s.textEncoder;

  const slots = Array.from({ length: H3_MAX_LORAS }, (_, i) => {
    const l = s.loras.filter((x) => x.enabled && x.name && x.name !== "None")[i];
    return l
      ? { on: true, lora: l.name, str: l.strength, vs: 1, as: 1 }
      : { on: true, lora: "None", str: 1, vs: 1, as: 1 };
  });
  node(wf, "2678").inputs.stack_data = JSON.stringify(slots);

  if (s.still) {
    // Kein Video: RIFE, Ton, Video-Datei und Continuity-Publish (braucht die Video-Datei) fallen weg.
    removeNodes(wf, ["1512:2714", "1512:2715", "1512:2717", "1512:2782", "2568", "2797"]);
    if (!s.livePreview) {
      removeNodes(wf, ["2737"]);
      node(wf, "1512:2592").inputs.model = ["2678", 0];
    }
    // Der Take hat je nach Frame-Raster ein paar fast gleiche Frames – nur den ersten behalten
    // (bei H3 der sauberste, weil er im Latent allein steht)
    wf["9605"] = { class_type: "ImageFromBatch", inputs: { image: ["1512:2671", 0], batch_index: 0, length: 1 } };
    let images: [string, number] = ["9605", 0];
    if (s.stillUpscale) {
      // optional schärfen: Upscale-Modell (z. B. 2x-AnimeSharpV4) auf jedes Bild
      wf["9600"] = { class_type: "UpscaleModelLoader", inputs: { model_name: s.stillUpscale } };
      wf["9601"] = { class_type: "ImageUpscaleWithModel", inputs: { upscale_model: ["9600", 0], image: images } };
      images = ["9601", 0];
    }
    const clip = safeClipName(s.clipName ?? "") || "bild";
    // SaveImage löst nur %year%/%month%/%day% serverseitig auf (%date:…% kann nur das ComfyUI-Frontend)
    wf["9610"] = { class_type: "SaveImage", inputs: { images, filename_prefix: `thumbnail/%year%-%month%-%day%/${clip}` } };
    return assertValid(wf);
  }

  if (!s.interpolation) {
    removeNodes(wf, ["1512:2714", "1512:2715"]);
    node(wf, "2568").inputs.images = ["1512:2671", 0];
    node(wf, "1512:2717").inputs.expression = "a"; // sonst doppelte Ausgabe-FPS
  }
  if (!s.livePreview) {
    removeNodes(wf, ["2737"]);
    node(wf, "1512:2592").inputs.model = ["2678", 0];
  }
  node(wf, "2568").inputs.quality = s.quality;
  // Clip-Name als Dateiname (der Video-Node hängt _00001, _00002 … an), Ordner bleibt nach Datum
  const clip = safeClipName(s.clipName ?? "");
  if (clip) node(wf, "2568").inputs.filename_prefix = `video/%date:yyyy-MM-dd%/${clip}`;
  // „Auto“ wählt bei DaSiWa zuerst AV1 – das importiert die iPhone-Fotos-App nicht.
  // Deshalb standardmäßig H.264 8-bit mit AAC in MP4 (Werte aus _CODEC_OPTIONS usw.).
  if (s.videoCodec !== "Auto") {
    Object.assign(node(wf, "2568").inputs, { codec: "H.264", container: "MP4", bit_depth: "8-bit", audio_codec: "AAC" });
  }

  return assertValid(wf);
}
