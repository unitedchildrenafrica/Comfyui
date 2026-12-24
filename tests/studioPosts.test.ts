import { describe, expect, it } from "vitest";
import { cleanPost, monthWeeks, postFolderName, shiftMonth } from "@/lib/studioPosts";
import { mergeStats, parseCount, parseCsv, parseDay, readStats, summarize } from "@/lib/studioStats";

const file = { filename: "milk_00001.mp4", subfolder: "ki-influencer/jade/reels/2026-12-24" };

describe("Posts", () => {
  it("nimmt nur gültige Tage und Uhrzeiten, die Figur kommt aus dem Ordner", () => {
    const p = cleanPost({ file, caption: " Still no milk. ", day: "2026-02-31", time: "25:00" });
    expect(p).toMatchObject({ figureId: "jade", caption: "Still no milk.", day: "", time: "", done: false });
    expect(cleanPost({ file, day: "2026-12-26", time: "18:30" })).toMatchObject({ day: "2026-12-26", time: "18:30" });
  });
  it("Ordnername im ZIP sortiert sich nach Termin", () => {
    expect(postFolderName(cleanPost({ file, day: "2026-12-26", time: "18:30" }))).toBe("2026-12-26_1830_jade_milk_00001");
    expect(postFolderName(cleanPost({ file }))).toBe("ohne-termin_jade_milk_00001");
  });
});

describe("Kalender", () => {
  it("Wochen beginnen am Montag, Randtage bleiben leer", () => {
    const w = monthWeeks("2026-12"); // 1.12.2026 = Dienstag
    expect(w[0]).toEqual([null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(w.flat().filter(Boolean)).toHaveLength(31);
    expect(w.every((x) => x.length === 7)).toBe(true);
    expect(monthWeeks("2027-02")[0][0]).toBe("2027-02-01");
  });
  it("blättert über den Jahreswechsel", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  });
});

describe("Auswertung: CSV", () => {
  it("liest Komma, Semikolon, Tab, Anführungszeichen, Zeilenumbrüche im Feld und BOM", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, ""y""\nz",2\r\n')).toEqual([["a", "b"], ['x, "y"\nz', "2"]]);
    expect(parseCsv("a;b\n1,5;2")).toEqual([["a", "b"], ["1,5", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("Zahlen und Tage in den üblichen Schreibweisen", () => {
    expect(["1234", "1,234", "1.234", "12.3K", "1,5M", "", "-", "1.234.567"].map(parseCount)).toEqual([1234, 1234, 1234, 12300, 1500000, 0, 0, 1234567]);
    expect(["2026-12-24T18:00:00", "12/24/2026 18:00", "24/12/2026", "24.12.2026", "Unsinn", "13/13/2026"].map(parseDay)).toEqual(["2026-12-24", "2026-12-24", "2026-12-24", "2026-12-24", "", ""]);
  });
  const CSV = "Post ID,Description,Publish time,Permalink,Views,Reach,Likes,Comments,Shares,Saves\n1,Milk,12/24/2026 18:00,https://x/1,1000,800,80,10,6,4\n2,Rain,12/25/2026 18:00,https://x/2,3000,2500,90,0,0,0\n";
  it("erkennt die Spalten von Instagram und die deutschen Namen", () => {
    const r = readStats(CSV, "jade");
    expect(r.rows[0]).toEqual({ figureId: "jade", key: "https://x/1", day: "2026-12-24", title: "Milk", url: "https://x/1", views: 1000, likes: 80, comments: 10, shares: 6, saves: 4 });
    const de = readStats("Titel;Datum;Aufrufe;Gefällt mir;Kommentare\nMilch;24.12.2026;500;20;5\n", "jade");
    expect(de.rows[0]).toMatchObject({ title: "Milch", day: "2026-12-24", views: 500, likes: 20, comments: 5, shares: 0 });
  });
  it("ohne Aufrufe-Spalte gibt es eine klare Meldung statt Nullen", () => {
    expect(() => readStats("Titel;Datum\nA;24.12.2026\n", "jade")).toThrow(/Aufrufe/);
    expect(() => readStats("", "jade")).toThrow(/leer/);
  });
  it("erneuter Import aktualisiert statt zu verdoppeln, andere Figuren bleiben", () => {
    const first = readStats(CSV, "jade").rows;
    const other = readStats(CSV, "raven").rows;
    const again = readStats(CSV.replace("1000,800", "1500,900"), "jade").rows;
    const all = mergeStats([...first, ...other], again);
    expect(all).toHaveLength(4);
    expect(all.find((r) => r.figureId === "jade" && r.title === "Milk")!.views).toBe(1500);
  });
  it("Summe, Quote und beste Posts je Figur", () => {
    const s = summarize(readStats(CSV, "jade").rows);
    expect(s).toMatchObject({ posts: 2, views: 4000, interactions: 190 });
    expect(s.rate).toBeCloseTo(0.0475);
    expect(s.top.map((r) => r.title)).toEqual(["Rain", "Milk"]);
    expect(summarize([]).rate).toBe(0);
  });
});
