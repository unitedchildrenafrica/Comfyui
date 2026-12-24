import { HD_UPSCALE_NODE } from "../hd";
import template from "@/workflows/MiniMaxH3WF.json";
import { buildH3Prompt, safeClipName } from "../h3prompt";
import { audioCutSeconds, cutAudio } from "../h3refs";
import type { H3Settings } from "../types";
import { type ApiWorkflow, assertValid, cleanFolder, clone, node, removeNodes } from "./common";

export interface H3JobInput {
  settings: H3Settings;
  seed: number;
  /** oberster Ausgabeordner statt „video“ (z. B. „hd“ für die HD-Fassungen) */
  folder?: string;
  /** zweiter Durchgang: Latent hochskalieren und nachschärfen (DaSiWa „Enhanced Upscale“), siehe lib/hd.ts */
  hires?: { scale: number; upscaleModel: string; denoise: number };
}

/** Node-ID des HD-Durchgangs */
export const HIRES_NODE = "9700";
/** Node-ID des Sigma-Shifts (nur wenn settings.sigmaShift gesetzt ist) */
export const SHIFT_NODE = "9620";
export const SHIFT_CLASS = "MiniMaxH3SigmaShift";
/** Node-IDs für das zusätzliche GIF (nur wenn settings.gif gesetzt ist) */
export const GIF_SCALE_NODE = "9630";
export const GIF_NODE = "9631";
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
  // Ton-Referenzen automatisch kürzen (Standard 4,5 s)
  return cutAudio(s.refs, audioCutSeconds(s))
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
 * Rechenzeit geht dafür in eine höhere Auflösung (eigene Bild-Auflösung, Standard nativ 1080p).
 */
export const H3_STILL_SECONDS = 0.1;

/** Bildgröße im Bild-Modus: eigene Auflösung, sonst (alte Jobs) die Video-Auflösung */
export function h3StillSize(s: Pick<H3Settings, "width" | "height" | "stillWidth" | "stillHeight">) {
  return { width: s.stillWidth ?? s.width, height: s.stillHeight ?? s.height };
}

export function buildWorkflow({ settings: input, seed, folder, hires: hiresIn }: H3JobInput): ApiWorkflow {
  // HD-Durchgang: vom Aufrufer („In HD neu erstellen“) oder aus den Einstellungen („Bild animieren“ in 1080p)
  const hires = hiresIn ?? (input.still ? undefined : input.hires);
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

  if (s.refImageSize) director.ref_image_size = s.refImageSize;

  Object.assign(node(wf, "2739").inputs, {
    seed_value: seed,
    seed_control_state: JSON.stringify({ mode: "fixed", last_seed: String(seed), recent: [String(seed)] }),
  });

  Object.assign(node(wf, "1512:2590").inputs, { steps: s.steps, scheduler: s.scheduler });
  node(wf, "1512:2598").inputs.sampler_name = s.sampler;
  node(wf, "1512:2586").inputs.unet_name = s.ditModel;
  node(wf, "1512:2588").inputs.unet_name = s.ditModel;
  node(wf, "1512:2587").inputs.clip_name = s.textEncoder;
  if (s.videoVae) node(wf, "1512:2584").inputs.vae_name = s.videoVae;

  const slots = Array.from({ length: H3_MAX_LORAS }, (_, i) => {
    const l = s.loras.filter((x) => x.enabled && x.name && x.name !== "None")[i];
    return l
      ? { on: true, lora: l.name, str: l.strength, vs: 1, as: 1 }
      : { on: true, lora: "None", str: 1, vs: 1, as: 1 };
  });
  node(wf, "2678").inputs.stack_data = JSON.stringify(slots);

  // Sigma-Shift: Modell hinter dem LoRA-Stack verschieben, nur für den Guider. Der Scheduler bleibt
  // am unverschobenen Modell – so verdrahten es die DaSiWa-Workflows (Beispiel „H3 Throat Time“ auf
  // Civitai, dort mit 12/3). Vorschau und Guider hängen danach am verschobenen Modell.
  let guiderModel: [string, number] = ["2678", 0];
  if (s.sigmaShift) {
    wf[SHIFT_NODE] = { class_type: SHIFT_CLASS, inputs: { shift_video: s.sigmaShift.video, shift_audio: s.sigmaShift.audio, model: ["2678", 0] } };
    guiderModel = [SHIFT_NODE, 0];
    node(wf, "2737").inputs.model = guiderModel;
  }

  if (s.still) {
    // Kein Video: RIFE, Ton, Video-Datei und Continuity-Publish (braucht die Video-Datei) fallen weg.
    removeNodes(wf, ["1512:2714", "1512:2715", "1512:2717", "1512:2782", "2568", "2797"]);
    if (!s.livePreview) {
      removeNodes(wf, ["2737"]);
      node(wf, "1512:2592").inputs.model = guiderModel;
    }
    // Der Take hat je nach Frame-Raster ein paar fast gleiche Frames – nur den ersten behalten
    // (bei H3 der sauberste, weil er im Latent allein steht)
    wf["9605"] = { class_type: "ImageFromBatch", inputs: { image: ["1512:2671", 0], batch_index: 0, length: 1 } };
    const images: [string, number] = ["9605", 0];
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
    node(wf, "1512:2592").inputs.model = guiderModel;
  }
  if (hires) {
    // Zweiter Durchgang zwischen Sampler und Decode: Das fertige Video+Audio-Latent wird hochskaliert
    // und kurz nachgeschärft (1 Schritt). Verdrahtung laut docs/minimax_h3_tiled_upscale.md der
    // DaSiWa-Nodes: Modell ohne Vorschau-Wrapper, Conditioning des ersten Durchgangs, dazu Director-
    // Guide + Video-VAE (Start-/Endbilder werden in Zielgröße neu kodiert). Der Ton bleibt unverändert.
    wf[HIRES_NODE] = {
      class_type: HD_UPSCALE_NODE,
      inputs: {
        model: ["2678", 0],
        conditioning: ["1512:2701", 0],
        latent: ["1512:2796", 0],
        scale: hires.scale,
        upscale_model: hires.upscaleModel,
        steps: 1,
        denoise: hires.denoise,
        seed,
        director_guide: ["2730", 0],
        vae: ["1512:2584", 0],
      },
    };
    node(wf, "1512:2671").inputs.samples = [HIRES_NODE, 0];
    node(wf, "1512:2782").inputs.samples = [HIRES_NODE, 0];
  }
  node(wf, "2568").inputs.quality = s.quality;
  // Clip-Name als Dateiname (der Video-Node hängt _00001, _00002 … an), Ordner bleibt nach Datum
  const clip = safeClipName(s.clipName ?? "");
  // „Bild animieren“ (H3) legt seine Clips neben die Wan-Animationen
  const out = folder || cleanFolder(s.outFolder ?? "") || (s.animate ? "animieren" : "");
  if (clip || out) node(wf, "2568").inputs.filename_prefix = `${out || "video"}/%date:yyyy-MM-dd%/${clip || "%date:hhmmss%"}`;
  if (s.gif) {
    // GIF wie bei Wan über VideoHelperSuite. Quelle sind die Bilder vor RIFE (ein GIF mit 48 fps spielen
    // Browser nicht sauber ab). VHS löst nur %year%/%month%/%day% auf – ergibt denselben Datumsordner.
    let frames: [string, number] = ["1512:2671", 0];
    if (s.gif.width && s.gif.height) {
      wf[GIF_SCALE_NODE] = { class_type: "ImageScale", inputs: { upscale_method: "lanczos", width: s.gif.width, height: s.gif.height, crop: "disabled", image: frames } };
      frames = [GIF_SCALE_NODE, 0];
    }
    wf[GIF_NODE] = {
      class_type: "VHS_VideoCombine",
      inputs: {
        frame_rate: s.frameRate,
        loop_count: 0,
        filename_prefix: `${out || "video"}/%year%-%month%-%day%/${clip || "clip"}`,
        format: "image/gif",
        pingpong: false,
        save_output: true,
        images: frames,
      },
    };
  }
  // „Auto“ wählt bei DaSiWa zuerst AV1 – das importiert die iPhone-Fotos-App nicht.
  // Deshalb standardmäßig H.264 8-bit mit AAC in MP4 (Werte aus _CODEC_OPTIONS usw.).
  if (s.videoCodec !== "Auto") {
    Object.assign(node(wf, "2568").inputs, { codec: "H.264", container: "MP4", bit_depth: "8-bit", audio_codec: "AAC" });
  }

  return assertValid(wf);
}
