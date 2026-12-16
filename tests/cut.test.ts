import { describe, expect, it } from "vitest";
import {
  CUT_HD_FOLDER,
  type MediaInfo,
  canCopy,
  cleanClips,
  clipNameOf,
  compareClips,
  partFileName,
  sortClips,
  cleanTrim,
  clipSeconds,
  concatArgs,
  concatLine,
  cutFileBase,
  cutSeconds,
  formatClock,
  hdStates,
  insertClips,
  isCutFolder,
  parseProbe,
  progressSeconds,
  segmentArgs,
  segmentCacheKey,
  targetOf,
  toSegment,
} from "@/lib/cut";
import { isHdFolder } from "@/lib/hd";

const info = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  width: 1376,
  height: 768,
  fps: "48/1",
  vcodec: "h264",
  pixFmt: "yuv420p",
  profile: "High",
  duration: 10,
  audio: { codec: "aac", rate: 48000, channels: 2 },
  ...over,
});
const clip = (over: Record<string, unknown> = {}) => ({ key: "a", promptId: "p1", filename: "Clip_1_00001.mp4", subfolder: "video/2026-12-16", label: "Clip_1", start: 0, end: null, ...over });

describe("Schnitt", () => {
  it("säubert Clips: ungültige Dateien fallen heraus, Schlüssel bleiben eindeutig", () => {
    const out = cleanClips([
      clip(),
      clip({ key: "a", promptId: "p2", filename: "Clip_2_00001.mp4" }),
      clip({ filename: "../etc/passwd" }),
      clip({ subfolder: "video/../.." }),
      clip({ subfolder: "/video/x/", key: "b", start: -3, end: 4, duration: 10 }),
      { nix: 1 },
      null,
    ]);
    expect(out).toHaveLength(3);
    expect(new Set(out.map((c) => c.key)).size).toBe(3);
    expect(out[0].key).toBe("a");
    expect(out[2]).toMatchObject({ subfolder: "video/x", start: 0, end: 4, duration: 10 });
    expect(cleanClips("x")).toEqual([]);
  });

  it("Kürzen: Ende am Clip-Ende = bis zum Ende, unsinnige Werte fallen weg", () => {
    expect(cleanTrim(1.5, 8, 10)).toEqual({ start: 1.5, end: 8 });
    expect(cleanTrim(0, 10, 10)).toEqual({ start: 0, end: null });
    expect(cleanTrim(0, 12, 10)).toEqual({ start: 0, end: null });
    expect(cleanTrim(5, 3, 10)).toEqual({ start: 5, end: null });
    expect(cleanTrim(11, null, 10)).toEqual({ start: 0, end: null });
    expect(cleanTrim(-1, 0, null)).toEqual({ start: 0, end: null });
  });

  it("Längen: Clip und ganzer Schnitt", () => {
    expect(clipSeconds({ start: 1, end: 4, duration: 10 })).toBe(3);
    expect(clipSeconds({ start: 2, end: null, duration: 10 })).toBe(8);
    expect(clipSeconds({ start: 2, end: null, duration: null })).toBeNull();
    expect(cutSeconds([{ start: 0, end: null, duration: 10 }, { start: 1, end: 4, duration: 10 }, { start: 0, end: null }])).toEqual({ seconds: 13, unknown: 1 });
    expect(formatClock(75)).toBe("1:15");
    expect(formatClock(3725)).toBe("1:02:05");
  });

  it("Dateiname aus dem Schnitt-Namen", () => {
    expect(cutFileBase("Mein Schnitt: Folge 1/2")).toBe("Mein_Schnitt_Folge_1_2");
    expect(cutFileBase("Größe")).toBe("Grosse");
    expect(cutFileBase("../..")).toBe("Schnitt");
  });

  it("liest ffprobe-Ausgabe", () => {
    const p = parseProbe({
      streams: [
        { codec_type: "audio", codec_name: "aac", sample_rate: "44100", channels: 2 },
        { codec_type: "video", codec_name: "h264", width: 1376, height: 768, avg_frame_rate: "48/1", r_frame_rate: "48/1", pix_fmt: "yuv420p", profile: "High" },
      ],
      format: { duration: "10.041667" },
    });
    expect(p).toMatchObject({ width: 1376, height: 768, fps: "48/1", vcodec: "h264", duration: 10.041667, audio: { codec: "aac", rate: 44100, channels: 2 } });
    expect(parseProbe({ streams: [{ codec_type: "audio" }] })).toBeNull();
    expect(parseProbe({ streams: [{ codec_type: "video", avg_frame_rate: "0/0", width: 4, height: 4 }] })?.fps).toBe("24/1");
  });

  it("ohne Kürzen und bei gleichem Format wird nur aneinandergehängt", () => {
    const a = toSegment({ start: 0, end: null }, "/o/a.mp4", info());
    const b = toSegment({ start: 0, end: null }, "/o/b.mp4", info({ duration: 12 }));
    expect(canCopy([a, b])).toBe(true);
    expect(canCopy([a, toSegment({ start: 1, end: null }, "/o/b.mp4", info())])).toBe(false);
    expect(canCopy([a, toSegment({ start: 0, end: null }, "/o/b.mp4", info({ width: 768, height: 1376 }))])).toBe(false);
    expect(canCopy([a, toSegment({ start: 0, end: null }, "/o/b.mp4", info({ fps: "24/1" }))])).toBe(false);
    expect(canCopy([a, toSegment({ start: 0, end: null }, "/o/b.mp4", info({ audio: null }))])).toBe(false);
    expect(canCopy([toSegment({ start: 0, end: null }, "/o/a.webm", info({ vcodec: "vp9" }))])).toBe(false);
    expect(canCopy([])).toBe(false);
  });

  it("Abschnitt: Kürzen wird an der echten Länge begrenzt", () => {
    expect(toSegment({ start: 2, end: 30 }, "/o/a.mp4", info())).toMatchObject({ start: 2, seconds: 8, trimmed: true });
    expect(toSegment({ start: 2, end: 6.5 }, "/o/a.mp4", info())).toMatchObject({ start: 2, seconds: 4.5, trimmed: true });
    expect(toSegment({ start: 0, end: null }, "/o/a.mp4", info())).toMatchObject({ start: 0, seconds: 10, trimmed: false });
  });

  it("ffmpeg-Argumente: Zielformat des ersten Clips, Stille für Clips ohne Ton", () => {
    const a = toSegment({ start: 1.5, end: 4 }, "/o/a.mp4", info({ width: 1377, height: 769 }));
    const quiet = toSegment({ start: 0, end: null }, "/o/b.mp4", info({ width: 768, height: 1376, audio: null }));
    const t = targetOf([a, quiet]);
    expect(t).toEqual({ width: 1376, height: 768, fps: "48/1" });
    expect(targetOf([a, quiet], 1)).toEqual({ width: 768, height: 1376, fps: "48/1" });
    const args = segmentArgs(a, t, "/c/seg.mp4");
    expect(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 6)).toEqual(["-ss", "1.500", "-t", "2.500", "-i", "/o/a.mp4"]);
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-vf") + 1]).toContain("scale=1376:768:force_original_aspect_ratio=decrease");
    expect(args[args.indexOf("-vf") + 1]).toContain("pad=1376:768");
    expect(args).toContain("0:a:0");
    expect(args.at(-1)).toBe("/c/seg.mp4");
    const q = segmentArgs(quiet, t, "/c/q.mp4");
    expect(q).not.toContain("-ss");
    expect(q).toContain("anullsrc=r=48000:cl=stereo");
    expect(q).toContain("1:a:0");
    expect(concatArgs("/c/list.txt", "/o/out.mp4")).toEqual(expect.arrayContaining(["-f", "concat", "-c", "copy", "+faststart"]));
    expect(concatLine("/o/it's.mp4")).toBe("file '/o/it'\\''s.mp4'");
  });

  it("Zwischenspeicher-Schlüssel hängt an Datei, Kürzen und Zielformat", () => {
    const a = toSegment({ start: 0, end: 4 }, "/o/a.mp4", info());
    const t = targetOf([a]);
    const k = segmentCacheKey(a, t, "1|2");
    expect(segmentCacheKey(a, t, "1|2")).toBe(k);
    expect(segmentCacheKey(a, t, "1|3")).not.toBe(k);
    expect(segmentCacheKey(toSegment({ start: 0, end: 5 }, "/o/a.mp4", info()), t, "1|2")).not.toBe(k);
    expect(segmentCacheKey(a, { ...t, width: 1920 }, "1|2")).not.toBe(k);
  });

  it("liest den Fortschritt von ffmpeg", () => {
    expect(progressSeconds("out_time_us=2500000")).toBe(2.5);
    expect(progressSeconds("out_time_ms=1000000")).toBe(1);
    expect(progressSeconds("frame=12")).toBeNull();
    expect(progressSeconds("out_time_us=N/A")).toBeNull();
  });

  it("HD-Schnitt: neueste HD-Fassung je Clip, sonst eingereiht / fehlt / Original", () => {
    const clips = [
      { promptId: "p1", filename: "a.mp4", subfolder: "video/x" },
      { promptId: "p2", filename: "b.mp4", subfolder: "video/x" },
      { promptId: "p3", filename: "c.mp4", subfolder: "video/x" },
      { promptId: "p4", filename: "d.mp4", subfolder: "video/x" },
      { promptId: "h9", filename: "e.mp4", subfolder: "hd/2026-12-16" },
      { promptId: "p1", filename: "a.mp4", subfolder: "video/x" },
    ];
    const files = [
      { filename: "a_hd_alt.mp4", subfolder: "hd/x", promptId: "h1", of: "p1", timestamp: 10 },
      { filename: "a_hd_neu.mp4", subfolder: "hd/x", promptId: "h2", of: "p1", timestamp: 20 },
    ];
    const states = hdStates(clips, files, { p3: "Animation (Wan)", p4: undefined }, new Set(["p2"]));
    expect(states.map((s) => s.state)).toEqual(["ready", "pending", "original", "missing", "ready", "ready"]);
    expect(states[0]).toMatchObject({ filename: "a_hd_neu.mp4", promptId: "h2" });
    expect(states[4]).toMatchObject({ filename: "e.mp4", subfolder: "hd/2026-12-16" });
    expect(states[2]).toMatchObject({ reason: "Animation (Wan)" });
  });

  it("Ordner: HD-Schnitte liegen im HD-Bereich der Galerie", () => {
    expect(isHdFolder(CUT_HD_FOLDER)).toBe(true);
    expect(isCutFolder("schnitt")).toBe(true);
    expect(isCutFolder("hd/schnitt")).toBe(true);
    expect(isCutFolder("schnitte")).toBe(false);
    expect(isCutFolder("hd/2026-12-16")).toBe(false);
  });
});

describe("Reihenfolge nach Clip-Nummer", () => {
  const f = (filename: string, over: Record<string, unknown> = {}) => ({ filename, subfolder: "video/2026-12-16", ...over });

  it("Clip-Name und Durchgang aus dem Dateinamen", () => {
    expect(clipNameOf("Clip_3_00002.mp4")).toEqual({ name: "Clip_3", take: 2 });
    expect(clipNameOf("Clip_35_-_Pool_00001_.mp4")).toEqual({ name: "Clip_35_-_Pool", take: 1 });
    expect(clipNameOf("Urlaub.mov")).toEqual({ name: "Urlaub", take: 0 });
    // vom Server umbenannt (gleicher Name von einem neuen Pod)
    expect(clipNameOf("Clip_3_00002__ab12cd34.mp4")).toEqual({ name: "Clip_3", take: 2 });
    expect(clipNameOf("Clip_3_00002__ab12cd34_2.mp4")).toEqual({ name: "Clip_3", take: 2 });
    // Zähler allein ist kein Name
    expect(clipNameOf("00012.mp4")).toEqual({ name: "00012", take: 0 });
  });

  it("erst alle Clip 1, dann alle Clip 2 … – egal in welcher Reihenfolge gewählt", () => {
    const picked = ["Clip_3_00001.mp4", "Clip_1_00002.mp4", "Clip_10_00001.mp4", "Clip_2_00001.mp4", "Clip_1_00001.mp4", "Clip_3_00002.mp4", "Clip_2_00003.mp4", "Clip_1_00003.mp4"].map((n) => f(n));
    expect(sortClips(picked).map((c) => c.filename)).toEqual([
      "Clip_1_00001.mp4",
      "Clip_1_00002.mp4",
      "Clip_1_00003.mp4",
      "Clip_2_00001.mp4",
      "Clip_2_00003.mp4",
      "Clip_3_00001.mp4",
      "Clip_3_00002.mp4",
      "Clip_10_00001.mp4",
    ]);
  });

  it("gleicher Clip an zwei Tagen: älterer Ordner zuerst; gleiche Datei: älteste zuerst, dann die Stelle im Clip", () => {
    const a = f("Clip_1_00001.mp4", { subfolder: "video/2026-12-17" });
    const b = f("Clip_1_00002.mp4", { subfolder: "video/2026-12-16" });
    expect(sortClips([a, b])).toEqual([b, a]);
    expect(compareClips(f("Clip_1_00001.mp4", { timestamp: 5 }), f("Clip_1_00001.mp4", { timestamp: 3 }))).toBeGreaterThan(0);
    // geteilte Stücke derselben Datei bleiben in ihrer Reihenfolge
    const front = f("Clip_2_00001.mp4", { start: 0, key: "vorn" });
    const back = f("Clip_2_00001.mp4", { start: 4, key: "hinten" });
    expect(sortClips([back, f("Clip_1_00001.mp4"), front]).map((c) => (c as { key?: string }).key)).toEqual([undefined, "vorn", "hinten"]);
  });

  it("Groß/Klein egal, Namen ohne Nummer alphabetisch", () => {
    expect(sortClips([f("clip_2_00001.mp4"), f("Clip_1_00001.mp4"), f("Intro_00001.mp4")]).map((c) => c.filename)).toEqual(["Clip_1_00001.mp4", "clip_2_00001.mp4", "Intro_00001.mp4"]);
  });

  it("neue Clips landen an ihrer Stelle im Schnitt, nicht am Ende", () => {
    const names = (list: { filename: string }[]) => list.map((c) => c.filename.replace(".mp4", ""));
    const cut = ["Clip_1_00001.mp4", "Clip_1_00002.mp4", "Clip_3_00001.mp4", "Clip_10_00001.mp4"].map((n) => f(n));
    // neuer Clip 2 zwischen Clip 1 und Clip 3; neuer Durchgang von Clip 1 und Clip 3 zu seiner Gruppe; Clip 11 ans Ende
    const added = ["Clip_11_00001.mp4", "Clip_3_00002.mp4", "Clip_2_00001.mp4", "Clip_1_00003.mp4"].map((n) => f(n));
    expect(names(insertClips(cut, added))).toEqual(["Clip_1_00001", "Clip_1_00002", "Clip_1_00003", "Clip_2_00001", "Clip_3_00001", "Clip_3_00002", "Clip_10_00001", "Clip_11_00001"]);
    // vorhandene Liste bleibt unangetastet
    expect(cut).toHaveLength(4);
    // leerer Schnitt = einfach sortiert; nichts Neues = unverändert
    expect(names(insertClips([], added))).toEqual(["Clip_1_00003", "Clip_2_00001", "Clip_3_00002", "Clip_11_00001"]);
    expect(insertClips(cut, [])).toEqual(cut);
    // früherer Durchgang kommt vor den späteren desselben Clips
    expect(names(insertClips([f("Clip_2_00004.mp4"), f("Clip_2_00006.mp4")], [f("Clip_2_00005.mp4"), f("Clip_2_00001.mp4")]))).toEqual(["Clip_2_00001", "Clip_2_00004", "Clip_2_00005", "Clip_2_00006"]);
    // derselbe Clip noch einmal: direkt hinter den vorhandenen
    expect(names(insertClips(cut, [f("Clip_1_00001.mp4")]))).toEqual(["Clip_1_00001", "Clip_1_00001", "Clip_1_00002", "Clip_3_00001", "Clip_10_00001"]);
  });

  it("von Hand umgestellter Schnitt: der neue Clip geht zu seiner Gruppe, die Reihenfolge bleibt", () => {
    const names = (list: { filename: string }[]) => list.map((c) => c.filename.replace(".mp4", ""));
    // Clip 3 bewusst an den Anfang gezogen
    const cut = ["Clip_3_00001.mp4", "Clip_1_00001.mp4", "Clip_2_00001.mp4"].map((n) => f(n));
    expect(names(insertClips(cut, [f("Clip_3_00002.mp4"), f("Clip_1_00002.mp4")]))).toEqual(["Clip_3_00001", "Clip_3_00002", "Clip_1_00001", "Clip_1_00002", "Clip_2_00001"]);
  });

  it("Dateinamen der einzeln exportierten Clips: durchnummeriert, Stellen nach Anzahl", () => {
    expect(partFileName(0, 5, "Clip_3_00002.mp4")).toBe("01_Clip_3_00002.mp4");
    expect(partFileName(11, 120, "Clip_3_00002.mp4")).toBe("012_Clip_3_00002.mp4");
    expect(partFileName(2, 5, "Clip_3_00002.webm", ".mp4")).toBe("03_Clip_3_00002.mp4");
    expect(partFileName(0, 1, "ohne")).toBe("01_ohne.mp4");
  });
});
