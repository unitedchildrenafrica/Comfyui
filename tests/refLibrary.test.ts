import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildWorkflow as buildH3 } from "@/lib/builders/h3";
import { H3_DIT_DEFAULT, H3_DIT_EROS, H3_DIT_VERSIONS, defaultH3Settings, h3DitFallback, isSingularityV2 } from "@/lib/defaults";
import { h3SamplingFor, switchH3Model } from "@/lib/h3models";
import { parseVideoBatch, settingsForItem, splitClipHead } from "@/lib/h3batch";
import {
  applyLibrary,
  cleanLibName,
  cleanLibrary,
  cleanPick,
  libNameError,
  LIB_GUIDE,
  libraryGuideText,
  libraryListText,
  nameFromFile,
  parseRefsLine,
  resolveLibrary,
  similarNames,
  uniqueLibName,
} from "@/lib/refLibrary";
import { planRefZip } from "@/lib/refZip";
import { AUDIO_CUT_DEFAULT, audioCutSeconds, cutAudio, refWarnings } from "@/lib/h3refs";
import type { H3Ref, LibRef } from "@/lib/types";

const img = (id: string, name: string, folder = "Charaktere"): LibRef => ({ id, name, folder, kind: "image", filename: `${id}.png` });
const LIB: LibRef[] = [
  img("a", "Mia Uniform"),
  img("b", "Mia Bikini"),
  img("c", "Lena Kleid"),
  img("d", "Strand Abend", "Settings"),
  { id: "v", name: "Tanz", folder: "", kind: "video", filename: "tanz.mp4", mediaMode: "video" },
  { id: "s", name: "Stimme Mia", folder: "Stimmen", kind: "audio", filename: "mia.mp3", trimEnd: 8 },
];
const many = Array.from({ length: 12 }, (_, i) => img(`m${i}`, `Bild ${i + 1}`));

const prompt = (subject: string) => `subject_definitions:
${subject}

summary:
Beach

retention_analysis:
x

detailed_description:
y

overall_soundscape:
waves, no dialogue, no speech, no voices

non_diegetic_music:
N/A`;

describe("Ref-Bibliothek: Namen", () => {
  it("säubert Namen und schlägt sie aus dem Dateinamen vor", () => {
    expect(cleanLibName("  <Mia,  Uniform>\n")).toBe("Mia Uniform");
    expect(nameFromFile("mia_uniform-rot (1).PNG")).toBe("mia uniform rot");
    expect(nameFromFile("ordner/IMG_4032.jpeg")).toBe("IMG 4032");
  });

  it("macht Namen eindeutig – Groß/klein, Leerzeichen und Unterstriche zählen nicht", () => {
    expect(uniqueLibName("mia_uniform", LIB)).toBe("mia_uniform 2");
    expect(uniqueLibName("Neu", LIB)).toBe("Neu");
    expect(uniqueLibName("", LIB)).toBe("Ref");
    // H3-eigene Tags sind als Name gesperrt
    expect(uniqueLibName("Picture 1", LIB)).toBe("Picture 1 Ref");
    expect(libNameError("picture 2", LIB)).toMatch(/H3-Tag/);
    expect(libNameError("MIA  BIKINI", LIB)).toMatch(/gibt es schon/);
    expect(libNameError("Mia Abendkleid", LIB)).toBeNull();
  });

  it("liest die Refs-Zeile", () => {
    expect(parseRefsLine("Refs: Mia Uniform, Strand Abend")).toEqual(["Mia Uniform", "Strand Abend"]);
    expect(parseRefsLine("**Referenzen: <Mia Uniform>; Tanz**")).toEqual(["Mia Uniform", "Tanz"]);
    expect(parseRefsLine("Refs: keine")).toEqual([]);
    expect(parseRefsLine("Ref-Tab 3")).toBeNull();
    expect(parseRefsLine("subject_definitions:")).toBeNull();
  });

  it("schlägt ähnliche Namen vor", () => {
    expect(similarNames("Mia Unifrom", LIB)).toContain("Mia Uniform");
    expect(similarNames("Zebra", LIB)).toEqual([]);
  });
});

describe("Ref-Bibliothek: Referenzen für einen Prompt", () => {
  it("nimmt die Auswahl in ihrer Reihenfolge", () => {
    const r = resolveLibrary("x", LIB, { pick: ["d", "a", "weg"] });
    expect(r.refs.map((x) => x.filename)).toEqual(["d.png", "a.png"]);
    expect(r.refs[0]).toEqual({ kind: "image", filename: "d.png" }); // nur Job-Felder, kein Name/Ordner
  });

  it("Namen im Text kommen dazu und werden zu Tags", () => {
    const r = resolveLibrary("<Subject 1> is the woman in <mia_uniform>, at <Strand Abend>. <d>[English] hi</d> moves like <Tanz>, voice <Stimme Mia>", LIB, { pick: ["d"] });
    expect(r.items.map((x) => x.name)).toEqual(["Strand Abend", "Mia Uniform", "Tanz", "Stimme Mia"]);
    expect(r.fromText).toEqual(["Mia Uniform", "Tanz", "Stimme Mia"]);
    expect(r.text).toBe("<Subject 1> is the woman in <Picture 2>, at <Picture 1>. <d>[English] hi</d> moves like <Video 1>, voice <Audio 1>");
    expect(r.unknownTags).toEqual([]);
    expect(r.refs[3]).toEqual({ kind: "audio", filename: "mia.mp3", trimEnd: 8 });
  });

  it("Refs-Zeile gilt genau so – die Auswahl zählt dann nicht", () => {
    const r = resolveLibrary("<Picture 1> and <Picture 2>", LIB, { pick: ["c"], listed: ["Mia Bikini", "strand  abend", "Gibtsnicht"] });
    expect(r.items.map((x) => x.name)).toEqual(["Mia Bikini", "Strand Abend"]);
    expect(r.unknown).toEqual(["Gibtsnicht"]);
  });

  it("meldet unbekannte <…>-Tags, lässt sie aber stehen", () => {
    const r = resolveLibrary("in <Mia Unifrom>", LIB, { pick: [] });
    expect(r.unknownTags).toEqual(["<Mia Unifrom>"]);
    expect(r.text).toBe("in <Mia Unifrom>");
  });

  it("Einzel-Prompt: ersetzt die Namen in den Blöcken", () => {
    const s = defaultH3Settings();
    s.blocks.subject_definitions = "<Subject 1> is the woman in <Mia Uniform>";
    s.blocks.detailed_description = "She stands at <Strand Abend>.";
    const { settings, resolved } = applyLibrary(s, LIB, ["d"]);
    expect(settings.refs.map((r) => r.filename)).toEqual(["d.png", "a.png"]);
    expect(settings.blocks.subject_definitions).toBe("<Subject 1> is the woman in <Picture 2>");
    expect(settings.blocks.detailed_description).toBe("She stands at <Picture 1>.");
    expect(resolved.fromText).toEqual(["Mia Uniform"]);
    // und der Workflow bekommt genau diese Bilder
    const wf = buildH3({ settings: { ...s, ...settings }, seed: 1 });
    const items = JSON.parse(String(wf["2730"].inputs.timeline_data)).items;
    expect(items.map((i: { value: string }) => i.value)).toEqual(["d.png", "a.png"]);
  });

  it("prüft Daten aus einer Anfrage", () => {
    expect(cleanLibrary("x")).toBeNull();
    expect(cleanLibrary([{ id: "1", name: "A", kind: "bild", filename: "a.png" }])).toBeNull();
    expect(cleanLibrary([{ id: "../x", name: "A", kind: "image", filename: "a.png" }])).toBeNull();
    const ok = cleanLibrary([
      { id: "1", name: "Mia", folder: "Charaktere", kind: "image", filename: "a.png", extra: "weg" },
      { id: "2", name: "mia", folder: 5, kind: "video", filename: "b.mp4", mediaMode: "audio", trimStart: 1 },
    ])!;
    expect(ok[0]).toEqual({ id: "1", name: "Mia", folder: "Charaktere", kind: "image", filename: "a.png" });
    expect(ok[1]).toEqual({ id: "2", name: "mia 2", folder: "", kind: "video", filename: "b.mp4", mediaMode: "audio", trimStart: 1 });
    expect(cleanPick(["2", "9", "2", 7], ok)).toEqual(["2"]);
  });

  it("Namensliste für Claude: nach Ordnern, eine Zeile pro Referenz, mit Beschreibung", () => {
    const lib = LIB.map((it) => (it.name === "Mia Uniform" ? { ...it, desc: "blonde Frau, Schuluniform" } : it));
    const text = libraryListText(lib);
    expect(text).toContain("Charaktere:\n- Lena Kleid\n- Mia Bikini\n- Mia Uniform — blonde Frau, Schuluniform");
    expect(text).toContain("Settings:\n- Strand Abend");
    expect(text).toContain("Ohne Ordner:\n- Tanz (Video)");
    expect(libraryGuideText(lib)).toBe(`${LIB_GUIDE}\n\n${text}`);
  });

  it("Beschreibung bleibt beim Speichern erhalten und wird gesäubert", () => {
    const out = cleanLibrary([{ ...LIB[0], desc: "  blonde   Frau\nUniform " }, LIB[1]])!;
    expect(out[0].desc).toBe("blonde Frau Uniform");
    expect("desc" in out[1]).toBe(false);
  });

  it("Anleitung steht wortgleich in der Doku", () => {
    const doc = readFileSync(path.join(import.meta.dirname, "../docs/claude-ref-bibliothek.md"), "utf8");
    expect(doc).toContain(LIB_GUIDE);
  });

  it("Beispiel aus der Anleitung läuft durch den Batch-Parser", () => {
    const example = LIB_GUIDE.slice(LIB_GUIDE.indexOf("Clip 12")).replace("(... die übrigen Blöcke ...)", "detailed_description:\nShe walks.\n\noverall_soundscape:\nWaves, no dialogue, no speech, no voices.");
    const two = "```\n" + example + "\n---\nClip 13\n\nRefs: keine\n\nsummary:\nAn empty beach.\n```";
    const res = parseVideoBatch(two, { mode: "REF2VA", noDialogue: true, library: LIB, pick: ["c"], source: "tabs" });
    expect(res.errors).toEqual([]);
    expect(res.items.map((i) => [i.name, i.duration, i.refNames])).toEqual([
      ["Clip 12", 8, ["Mia Uniform", "Strand Abend"]],
      ["Clip 13", null, []],
    ]);
    expect(res.items[0].blocks!.subject_definitions).toBe("<Subject 1> is the woman from <Picture 1>.");
    expect(res.items[0].blocks!.summary).toContain("from <Picture 2> at sunset");
  });
});

describe("Ref-Bibliothek im Video-Batch", () => {
  const REF = { mode: "REF2VA", noDialogue: true };
  const tabs = [[{ kind: "image" as const, filename: "tab1.png" }], []];

  it("Refs-Zeile pro Clip, sonst gilt der Schalter", () => {
    const text = [
      `Refs: Mia Uniform, Strand Abend\nClip 1\nDauer 8\n${prompt("<Subject 1> is the woman in <Picture 1> at <Picture 2>")}`,
      `Clip 2\n${prompt("<Subject 1> is <Lena Kleid>")}`,
      `Ref-Tab 1\nClip 3\n${prompt("<Subject 1> is the woman in <Picture 1>")}`,
    ].join("\n---\n");
    const r = parseVideoBatch(text, { ...REF, tabs, defaultTab: 2, library: LIB, pick: ["b"], source: "library" });
    expect(r.errors).toEqual([]);
    expect(r.items.map((i) => i.name)).toEqual(["Clip 1", "Clip 2", "Clip 3"]);
    // Clip 1: genau die Zeile, mit Dauer
    expect(r.items[0].refNames).toEqual(["Mia Uniform", "Strand Abend"]);
    expect(r.items[0].refs?.map((x) => x.filename)).toEqual(["a.png", "d.png"]);
    expect(r.items[0].duration).toBe(8);
    // Clip 2: Auswahl (Mia Bikini) + Name aus dem Text, der zum Tag wird
    expect(r.items[1].refNames).toEqual(["Mia Bikini", "Lena Kleid"]);
    expect(r.items[1].blocks?.subject_definitions).toBe("<Subject 1> is <Picture 2>");
    // Clip 3: ausdrücklich Ref-Tab 1 – trotz Schalter auf Bibliothek
    expect(r.items[2].refNames).toBeNull();
    expect(r.items[2].refTab).toBe(1);
    expect(r.items[2].refs?.map((x) => x.filename)).toEqual(["tab1.png"]);
    // gespeicherte Job-Einstellungen enthalten weder Bibliothek noch Auswahl
    const s = settingsForItem({ ...defaultH3Settings(), refLibrary: LIB, refPick: ["b"], refSource: "library", refTabs: tabs }, r.items[1]);
    expect(s.refs.map((x) => x.filename)).toEqual(["b.png", "c.png"]);
    expect("refLibrary" in s || "refPick" in s || "refSource" in s || "refTabs" in s).toBe(false);
  });

  it("Schalter auf Ref-Tabs: Clips ohne Zeile nehmen den Tab, eine Refs-Zeile trotzdem die Bibliothek", () => {
    const text = `Clip 1\n${prompt("a")}\n---\nRefs: Lena Kleid\nClip 2\n${prompt("b")}`;
    const r = parseVideoBatch(text, { ...REF, tabs, defaultTab: 1, library: LIB, pick: ["a"], source: "tabs" });
    expect(r.errors).toEqual([]);
    expect(r.items[0].refTab).toBe(1);
    expect(r.items[0].refNames).toBeNull();
    expect(r.items[1].refNames).toEqual(["Lena Kleid"]);
  });

  it("unbekannter Name und mehr als 9 Bilder sind Fehler, nicht stillschweigend weg", () => {
    const text = `Refs: Mia Unifrom\nClip 1\n${prompt("a")}\n---\nRefs: ${many.slice(0, 10).map((m) => m.name).join(", ")}\nClip 2\n${prompt("b")}`;
    const r = parseVideoBatch(text, { ...REF, library: [...LIB, ...many], source: "library" });
    expect(r.items).toEqual([]);
    expect(r.errors[0].message).toMatch(/„Clip 1“: „Mia Unifrom“ gibt es nicht in der Ref-Bibliothek \(ähnlich: Mia Uniform/);
    expect(r.errors[1].message).toMatch(/„Clip 2“: Höchstens 9 Referenzbilder pro Clip – hier sind es 10/);
  });

  it("Ref-Tab und Refs zusammen ist ein Fehler; ohne Bibliothek gibt es einen Hinweis", () => {
    const both = parseVideoBatch(`Ref-Tab 1\nRefs: Mia Uniform\nClip 1\n${prompt("a")}`, { ...REF, tabs, library: LIB });
    expect(both.errors[0].message).toMatch(/nicht beides/);
    const none = parseVideoBatch(`Refs: Mia Uniform\nClip 1\n${prompt("a")}`, { ...REF, tabs, defaultTab: 1 });
    expect(none.errors).toEqual([]);
    expect(none.items[0].warnings.join(" ")).toMatch(/Ref-Bibliothek nicht geladen/);
    expect(none.items[0].refTab).toBe(1);
  });

  it("„Refs: keine“ = Clip ohne Referenzen", () => {
    const r = parseVideoBatch(`Refs: keine\nClip 1\n${prompt("a")}`, { ...REF, library: LIB, pick: ["a"], source: "library" });
    expect(r.items[0].refs).toEqual([]);
    expect(r.items[0].warnings.join(" ")).not.toMatch(/keine Referenzen gewählt/);
  });

  it("einzeln eingefügter Prompt: Kopfzeilen über und unter der Clip-Zeile", () => {
    const h = splitClipHead("```\nRefs: Mia Uniform, Tanz\nClip 7\nDauer 6\n" + prompt("a") + "\n```");
    expect(h.name).toBe("Clip 7");
    expect(h.refs).toEqual(["Mia Uniform", "Tanz"]);
    expect(h.duration).toBe(6);
    expect(h.tab).toBeNull();
    expect(h.text.startsWith("subject_definitions:")).toBe(true);
    expect(splitClipHead(`Ref-Tab 3\nClip 8\n${prompt("a")}`).tab).toBe(3);
  });
});

describe("Refs-ZIP mit Bibliothek", () => {
  const d = { tabs: [[{ kind: "image" as const, filename: "a.png" }]], extra: null, groups: [], allFiles: ["a.png", "d.png", "lose.png"], library: LIB.slice(0, 4) };
  it("nur Bibliothek: Ordner und Namen wie in der App", () => {
    expect(planRefZip(d, { scope: "library" }).map((e) => e.zipPath)).toEqual([
      "Bibliothek/Charaktere/Mia Uniform.png",
      "Bibliothek/Charaktere/Mia Bikini.png",
      "Bibliothek/Charaktere/Lena Kleid.png",
      "Bibliothek/Settings/Strand Abend.png",
    ]);
  });
  it("alle: Bibliothek kommt dazu, ihre Dateien zählen nicht als „Ohne Tab“", () => {
    const paths = planRefZip(d, { scope: "all" }).map((e) => e.zipPath);
    expect(paths).toContain("Tab 1/a.png");
    expect(paths).toContain("Bibliothek/Settings/Strand Abend.png");
    expect(paths.filter((p) => p.startsWith("Ohne Tab/"))).toEqual(["Ohne Tab/lose.png"]);
  });
});

describe("Video-Modelle", () => {
  it("Standard ist Singularity v1.3; ein fehlendes Modell wird auf ein vorhandenes umgestellt", () => {
    const v2 = "Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors";
    expect(H3_DIT_DEFAULT).toBe("Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors");
    expect(defaultH3Settings().ditModel).toBe(H3_DIT_DEFAULT);
    expect(h3DitFallback(v2, [H3_DIT_DEFAULT, "anima-base-v1.0.safetensors"])).toBe(H3_DIT_DEFAULT);
    expect(h3DitFallback(H3_DIT_DEFAULT, [v2])).toBe(v2); // Pod hat nur V2
    expect(h3DitFallback(v2, [v2, H3_DIT_DEFAULT])).toBeNull(); // beide da → Wahl bleibt
    expect(h3DitFallback(v2, [])).toBeNull(); // Pod nicht erreichbar → nichts ändern
    expect(h3DitFallback(v2, ["anima-base-v1.0.safetensors"])).toBeNull();
    expect(isSingularityV2(v2)).toBe(true);
    // Schnellwahl: Links wie in pod/setup.sh
    expect(H3_DIT_VERSIONS.map((v) => v.file)).toEqual([H3_DIT_DEFAULT, H3_DIT_EROS, v2]);
    const sh = readFileSync(path.join(__dirname, "..", "pod", "setup.sh"), "utf8");
    const repo = sh.match(/SING_REPO="\$HF(\/[^"]+)"/)![1];
    for (const v of H3_DIT_VERSIONS) expect(sh).toContain(v.file);
    expect(H3_DIT_VERSIONS[0].url).toBe(`https://huggingface.co${repo}/${H3_DIT_DEFAULT}`);
    expect(H3_DIT_VERSIONS[2].url).toBe(`https://huggingface.co${repo}/${v2}`);
    expect(sh).toContain('extra "$HF/TenStrip/10Eros-Max/resolve/main/$EROS"');
    expect(H3_DIT_VERSIONS[1].url).toBe(`https://huggingface.co/TenStrip/10Eros-Max/resolve/main/${H3_DIT_EROS}`);
    expect(sh).toMatch(/SING="\$\{SINGULARITY_VERSION:-1\.3\}"/);
  });

  it("Modellwechsel: jedes Video-Modell behält seine Sampling-Werte", () => {
    const start = { ditModel: H3_DIT_DEFAULT, steps: 12, scheduler: "normal", sampler: "euler" };
    // erster Wechsel auf 10Eros: empfohlene Werte, die von v1.3 werden gemerkt
    const a = switchH3Model(start, H3_DIT_EROS, {});
    expect(a.patch).toEqual({ ditModel: H3_DIT_EROS, steps: 8, scheduler: "simple", sampler: "lcm" });
    expect(a.memory[H3_DIT_DEFAULT]).toEqual({ steps: 12, scheduler: "normal", sampler: "euler" });
    // dort auf res_multistep gestellt, zurück zu v1.3: eigene 12 Steps kommen wieder
    const onEros = { ditModel: H3_DIT_EROS, steps: 6, scheduler: "simple", sampler: "res_multistep" };
    const b = switchH3Model(onEros, H3_DIT_DEFAULT, a.memory);
    expect(b.patch).toEqual({ ditModel: H3_DIT_DEFAULT, steps: 12, scheduler: "normal", sampler: "euler" });
    // und wieder hin: die eigenen 10Eros-Werte statt der empfohlenen
    const c = switchH3Model({ ...start, ...b.patch } as typeof start, H3_DIT_EROS, b.memory);
    expect(c.patch).toMatchObject({ steps: 6, sampler: "res_multistep" });
    // Pod kennt lcm nicht → Sampler bleibt, der Rest wechselt
    const d = switchH3Model(start, H3_DIT_EROS, {}, { samplers: ["euler"], schedulers: ["normal", "simple"] });
    expect(d.patch).toEqual({ ditModel: H3_DIT_EROS, steps: 8, scheduler: "simple", sampler: "euler" });
    // unbekanntes Modell: nur das Modell wechselt; gleiches Modell: nichts
    expect(switchH3Model(start, "anderes.safetensors", {}).patch).toEqual({ ditModel: "anderes.safetensors" });
    expect(switchH3Model(start, H3_DIT_DEFAULT, {}).patch).toEqual({});
    // kaputter Speicher wird ignoriert
    expect(h3SamplingFor(H3_DIT_EROS, { [H3_DIT_EROS]: { steps: NaN } as never })).toEqual({ steps: 8, scheduler: "simple", sampler: "lcm" });
  });

  it("Referenzgröße und Video-VAE landen im Workflow, ohne Angabe bleibt der Export", () => {
    const plain = buildH3({ settings: defaultH3Settings(), seed: 1 });
    expect(plain["2730"].inputs.ref_image_size).toBe("match");
    expect(plain["1512:2584"].inputs.vae_name).toBe("MiniMaxH3/minimax_h3_video_vae_fp16.safetensors");
    const wf = buildH3({ settings: { ...defaultH3Settings(), refImageSize: "max", videoVae: "MiniMaxH3/minimax_h3_video_vae_int8_convrot.safetensors" }, seed: 1 });
    expect(wf["2730"].inputs.ref_image_size).toBe("max");
    expect(wf["1512:2584"].inputs.vae_name).toBe("MiniMaxH3/minimax_h3_video_vae_int8_convrot.safetensors");
  });
});

describe("Audio automatisch kürzen", () => {
  const img = { kind: "image" as const, filename: "a.png" };
  it("kürzt Audio und Nur-Ton-Videos auf 4,5 s ab Start, ein früheres Ende bleibt", () => {
    const refs: H3Ref[] = [
      img,
      { kind: "audio", filename: "lang.wav", duration: 12 },
      { kind: "audio", filename: "start.wav", duration: 12, trimStart: 2, trimEnd: 10 },
      { kind: "audio", filename: "kurz.wav", duration: 3 },
      { kind: "audio", filename: "eigen.wav", duration: 12, trimEnd: 4 },
      { kind: "audio", filename: "unbekannt.wav" },
      { kind: "video", filename: "ton.mp4", mediaMode: "audio", duration: 9 },
      { kind: "video", filename: "bildton.mp4", mediaMode: "video_audio", duration: 9 },
    ];
    const out = cutAudio(refs, AUDIO_CUT_DEFAULT);
    expect(out.map((r) => r.trimEnd)).toEqual([undefined, 4.5, 6.5, undefined, 4, 4.5, 4.5, undefined]);
    expect(out[0]).toBe(refs[0]);
    expect(cutAudio(refs, 0)).toBe(refs);
    expect(audioCutSeconds({})).toBe(4.5);
    expect(audioCutSeconds({ audioCut: 0 })).toBe(0);
  });

  it("drei lange Stimmen geben keine 15-s-Warnung mehr, der Job bekommt trim_end", () => {
    const refs: H3Ref[] = [img, ...["a", "b", "c"].map((n) => ({ kind: "audio" as const, filename: `${n}.wav`, duration: 12 }))];
    expect(refWarnings(refs).join(" ")).toMatch(/Aller Ton zusammen/);
    expect(refWarnings(cutAudio(refs, AUDIO_CUT_DEFAULT))).toEqual([]);
    const s = { ...defaultH3Settings(), refs };
    const items = (wf: ReturnType<typeof buildH3>) => JSON.parse(wf["2730"].inputs.timeline_data as string).items as { type: string; trim_end?: number }[];
    expect(items(buildH3({ settings: s, seed: 1 })).filter((i) => i.type === "audio").map((i) => i.trim_end)).toEqual([4.5, 4.5, 4.5]);
    // alter Job ohne das Feld: Standard gilt; ausdrücklich aus: ungekürzt
    expect(items(buildH3({ settings: { ...s, audioCut: undefined }, seed: 1 }))[1].trim_end).toBe(4.5);
    expect(items(buildH3({ settings: { ...s, audioCut: 0 }, seed: 1 }))[1].trim_end).toBeUndefined();
  });
});
