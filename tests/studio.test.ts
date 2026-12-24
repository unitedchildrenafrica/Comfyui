import { describe, expect, it } from "vitest";
import { buildWorkflow as buildH3 } from "@/lib/builders/h3";
import { reelIdeas } from "@/lib/studioIdeas";
import {
  BUILTIN_FIGURES,
  REEL_MAX_SECONDS,
  STUDIO_FOLDER,
  SWAP_MAX_SECONDS,
  type ReelDraft,
  type SwapSource,
  cleanDraft,
  cleanFigure,
  defaultDraft,
  figureText,
  isStudioFolder,
  reelImagePrompt,
  reelImageSettings,
  reelProblems,
  reelVideoPrompt,
  reelVideoSettings,
  spokenWords,
  studioSlug,
} from "@/lib/studio";

const jade = BUILTIN_FIGURES.find((f) => f.id === "jade")!;
const draft = (over: Partial<ReelDraft> = {}): ReelDraft => ({ ...defaultDraft("jade"), place: "a small corner shop at dusk", outfit: "a black hoodie", line: "I went out for milk. That was two hours ago.", ...over });
const errors = (d: ReelDraft) => reelProblems(jade, d).filter((p) => p.level === "error").map((p) => p.code);
const warnings = (d: ReelDraft) => reelProblems(jade, d).filter((p) => p.level === "warn").map((p) => p.code);

describe("Studio: Figuren", () => {
  it("legt Jade, Raven und Blair als erwachsene, erfundene Figuren mit LoRA-Werten an", () => {
    expect(BUILTIN_FIGURES.map((f) => f.id)).toEqual(["jade", "raven", "blair"]);
    for (const f of BUILTIN_FIGURES) {
      expect(f.age).toBe(28);
      expect(figureText(f)).toMatch(/^28-year-old adult /);
      expect(f.trigger).toMatch(/^[a-z0-9]+$/);
      expect(f.loras.map((l) => l.file)).toEqual([expect.stringMatching(/^krea2_/), "look_candid.safetensors", "inline-skin-lora-krea-2-raw.safetensors"]);
    }
    expect(jade.loras.map((l) => l.strength)).toEqual([0.2, 0.7, 0.4]);
    expect(BUILTIN_FIGURES[1].loras.map((l) => l.strength)).toEqual([0.35, 0.7, 0.3]);
  });
  it("lässt kein Alter unter 21 zu und säubert Eingaben", () => {
    const f = cleanFigure({ ...jade, age: 17, id: "../x", loras: [{ file: "a.safetensors", strength: 9 }, { file: "", strength: 1 }] });
    expect(f.age).toBe(21);
    expect(f.id).toBe("x");
    expect(f.loras).toEqual([{ file: "a.safetensors", strength: 2 }]);
  });
  it("macht aus Namen einen Ordnernamen", () => {
    expect(studioSlug("Jade Mori")).toBe("jade_mori");
    expect(studioSlug("  Zoë / Ä ")).toBe("zoe_ae");
  });
});

describe("Studio: strikt getrennter Ordner", () => {
  it("erkennt nur den eigenen Ordner", () => {
    expect(isStudioFolder(STUDIO_FOLDER)).toBe(true);
    expect(isStudioFolder(`${STUDIO_FOLDER}/jade/reels`)).toBe(true);
    expect(isStudioFolder(`${STUDIO_FOLDER}2`)).toBe(false);
    expect(isStudioFolder("video/2026-12-25")).toBe(false);
  });
});

describe("Studio: Startbild", () => {
  it("baut den Bild-Prompt nach dem Rezept", () => {
    const p = reelImagePrompt(jade, draft());
    expect(p).toMatch(/^inline-skin-lora, detailed skin texture\. r3alism, an amateur smartphone snapshot of j4demori, a 28-year-old adult/);
    expect(p).toContain("wearing a black hoodie");
    expect(p).toContain("a small corner shop at dusk");
    expect(p).toContain("framed from the hips up");
    expect(p).not.toMatch(/full body|biting lip|toned stomach/i);
  });
  it("nimmt Krea 2 mit 8 Schritten, CFG 1, 768x1344 und legt im Studio-Ordner ab", () => {
    const s = reelImageSettings(jade, draft(), 4);
    expect(s).toMatchObject({ generator: "krea2", width: 768, height: 1344, steps: 8, cfg: 1, sampler: "euler", scheduler: "simple", batchSize: 4, folder: `${STUDIO_FOLDER}/jade/startbilder` });
    expect(s.upscale.enabled).toBe(false);
    expect(s.loras).toHaveLength(3);
  });
});

describe("Studio: Video", () => {
  it("setzt gesprochenen Text im H3-Format und lässt das Ende still", () => {
    const p = reelVideoPrompt(jade, draft(), { cameraRef: false });
    expect(p).toContain("(S1) <d>[English] I went out for milk. That was two hours ago.</d>");
    expect(p).toMatch(/final two seconds[^.]*lips closed/i);
    expect(p).toMatch(/overall_soundscape:\n?.+/);
    expect(p).toMatch(/non_diegetic_music:\s*N\/A\s*$/);
    expect(p).not.toMatch(/bounc|jiggl|sway|heav/i);
  });
  it("stumme Clips: keine Sprach-Tags, dafür die Kein-Dialog-Zeile", () => {
    const p = reelVideoPrompt(jade, draft({ speak: false, line: "wird ignoriert" }), { cameraRef: false });
    expect(p).not.toMatch(/<d>|\(S1\)|wird ignoriert/);
    expect(p).toContain("no dialogue, no speech, no voices");
    expect(p).toContain("lips closed");
  });
  it("mit Kamera-Referenz: REF2VA, Person aus Picture 1, nur der Filmstil aus Video 1", () => {
    const s = reelVideoSettings(jade, draft(), { image: "start.png", cameraVideo: "kamera.mp4" });
    expect(s.mode).toBe("REF2VA");
    expect(s.refs).toEqual([
      { kind: "image", filename: "start.png" },
      { kind: "video", filename: "kamera.mp4", trimEnd: 5, mediaMode: "video" },
    ]);
    expect(s.fullPrompt).toContain("<Picture 1>");
    expect(s.fullPrompt).toMatch(/<Video 1>[^.]*only/i);
    const timeline = JSON.parse(String(buildH3({ settings: s, seed: 1 })["2730"].inputs.timeline_data));
    expect(timeline.items.map((i: { type: string }) => i.type)).toEqual(["image", "video"]);
    expect(timeline.resolved_prompt).toBe(s.fullPrompt);
  });
  it("legt das Video im Ordner der Figur ab", () => {
    const wf = buildH3({ settings: reelVideoSettings(jade, draft({ title: "Milk run" }), { image: "start.png" }), seed: 1 });
    expect(wf["2568"].inputs.filename_prefix).toBe(`${STUDIO_FOLDER}/jade/reels/%date:yyyy-MM-dd%/milk_run`);
  });
  it("ohne Kamera-Referenz: I2VA und kein Verweis auf Video 1", () => {
    const s = reelVideoSettings(jade, draft(), { image: "start.png" });
    expect(s.mode).toBe("I2VA");
    expect(s.refs).toHaveLength(1);
    expect(s.fullPrompt).not.toContain("<Video 1>");
  });
  it("Hochformat, 24 fps, Realismus-LoRAs, höchstens 15 Sekunden", () => {
    const s = reelVideoSettings(jade, cleanDraft(draft({ seconds: 40 })), { image: "start.png" });
    expect(s).toMatchObject({ width: 768, height: 1344, frameRate: 24, duration: REEL_MAX_SECONDS });
    expect(s.loras.map((l) => [l.name, l.strength])).toEqual([["h3_realism_people.safetensors", 0.7], ["h3_realism_slider.safetensors", 1]]);
    expect(s.fullPrompt.startsWith("r34l1sm")).toBe(true);
  });
});

describe("Studio: Prompt-Prüfung", () => {
  it("lässt einen normalen Entwurf durch", () => {
    expect(errors(draft())).toEqual([]);
    expect(warnings(draft())).toEqual([]);
  });
  it("sperrt Nacktheit und sexuelle Handlungen in jedem Feld", () => {
    for (const over of [{ outfit: "topless" }, { outfit: "a sheer see-through top" }, { action: "she undresses" }, { line: "Watch me have sex" }, { place: "a nude beach" }]) expect(errors(draft(over))).toContain("explicit");
    expect(errors(draft({ outfit: "a nude-coloured trench coat" }))).not.toContain("explicit");
  });
  it("sperrt alles, was die Figur minderjährig wirken lässt", () => {
    for (const over of [{ outfit: "a school uniform" }, { mood: "teen girl look" }, { place: "outside a high school" }, { outfit: "schoolgirl skirt" }]) expect(errors(draft(over))).toContain("age");
    expect(errors(draft({ place: "a canteen kitchen, nineteen plates" }))).toEqual([]);
  });
  it("verlangt Ort, Outfit und bei Sprache einen Satz", () => {
    expect(errors(draft({ place: "", outfit: " " }))).toEqual(["place", "outfit"]);
    expect(errors(draft({ line: "" }))).toContain("line");
    expect(errors(draft({ line: "", speak: false }))).toEqual([]);
  });
  it("warnt bei zu viel Text, Zoom, Füßen, Schrift und Bewegungswörtern", () => {
    expect(spokenWords("I went out for milk. That's it.")).toBe(7);
    expect(warnings(draft({ line: Array(24).fill("word").join(" ") }))).toContain("words");
    expect(warnings(draft({ seconds: 15, line: Array(24).fill("word").join(" ") }))).not.toContain("words");
    expect(warnings(draft({ action: "slow zoom in while she sways" }))).toEqual(expect.arrayContaining(["camera", "motion"]));
    expect(warnings(draft({ outfit: "a coat and high heels" }))).toContain("framing");
    expect(warnings(draft({ action: "she holds a can with a logo" }))).toContain("lettering");
  });
});

describe("Studio: Personentausch", () => {
  const source: SwapSource = { video: "gehen.mp4", duration: 12, from: 3, person: "the woman in the red jacket", origin: "self", originNote: "", landscape: false };
  const swap = (over: Partial<SwapSource> = {}, d: Partial<ReelDraft> = {}) => draft({ place: "", line: "", swap: { ...source, ...over }, ...d });

  it("Herkunft, Video und Zielperson sind Pflicht, Ort und Satz nicht", () => {
    expect(errors(swap())).toEqual([]);
    expect(errors(swap({ origin: "" }))).toEqual(["origin"]);
    expect(errors(swap({ video: "", person: " " }))).toEqual(["video", "person"]);
    expect(errors(swap({}, { outfit: "" }))).toEqual(["outfit"]);
  });
  it("Lizenz und Einwilligung brauchen einen Vermerk, selbst gedreht nicht", () => {
    expect(errors(swap({ origin: "licensed" }))).toEqual(["origin"]);
    expect(errors(swap({ origin: "consent", originNote: "Chat vom 3.12." }))).toEqual([]);
  });
  it("nur Erwachsene, keine Nacktheit", () => {
    expect(errors(swap({ person: "the teen girl on the left" }))).toContain("age");
    expect(errors(swap({ person: "the topless man" }))).toContain("explicit");
  });
  it("höchstens 5 Sekunden, Unbekanntes in der Herkunft zählt als fehlend", () => {
    const d = cleanDraft({ ...swap(), seconds: 15, swap: { ...source, origin: "geklaut" as never } });
    expect(d.seconds).toBe(SWAP_MAX_SECONDS);
    expect(d.swap!.origin).toBe("");
    expect(cleanDraft(draft()).swap).toBeNull();
  });
  it("Startbild zeigt die Figur vor neutralem Hintergrund", () => {
    const p = reelImagePrompt(jade, swap());
    expect(p).toMatch(/plain light grey/);
    expect(p).toContain("j4demori");
    expect(p).not.toContain("selfie");
  });
  it("Video: REF2VA mit Bild und Video-Ausschnitt ohne Originalton, nur die Tausch-LoRA mit 1.0", () => {
    const s = reelVideoSettings(jade, cleanDraft({ ...swap(), seconds: 5 }), { image: "jade.png" });
    expect(s.mode).toBe("REF2VA");
    expect(s.refs).toEqual([{ kind: "image", filename: "jade.png" }, { kind: "video", filename: "gehen.mp4", trimStart: 3, trimEnd: 8, mediaMode: "video" }]);
    expect(s.loras).toEqual([{ name: "h3_character_swap.safetensors", strength: 1, enabled: true }]);
    expect(s.duration).toBe(5);
    expect(s.fullPrompt).toContain("Replace only the woman in the red jacket in <Video 1> with the character in <Picture 1>.");
    expect(s.fullPrompt).toMatch(/non_diegetic_music:\s*N\/A/);
    const wide = reelVideoSettings(jade, swap({ landscape: true }), { image: "jade.png" });
    expect([wide.width, wide.height]).toEqual([1344, 768]);
  });
  it("kürzt auf das, was vom Video übrig ist", () => {
    const s = reelVideoSettings(jade, swap({ duration: 6, from: 3 }), { image: "a.png" });
    expect(s.duration).toBe(3);
    expect(errors(swap({ duration: 4, from: 3 }))).toEqual(["video"]);
  });
});

describe("Studio: fertige Ideen", () => {
  for (const f of BUILTIN_FIGURES) {
    it(`${f.name}: 5 mit Satz, 3 ohne, kein Ort doppelt, keine Regel verletzt`, () => {
      const ideas = reelIdeas(f.id);
      expect(ideas.filter((i) => i.speak)).toHaveLength(5);
      expect(ideas.filter((i) => !i.speak)).toHaveLength(3);
      expect(new Set(ideas.map((i) => i.place)).size).toBe(8);
      for (const i of ideas) {
        expect({ title: i.title, problems: reelProblems(f, i).map((p) => p.message) }).toEqual({ title: i.title, problems: [] });
        expect(cleanDraft(i)).toEqual(i);
      }
    });
  }
});

