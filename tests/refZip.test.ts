import { describe, expect, it } from "vitest";
import { planRefZip } from "@/lib/refZip";
import type { H3Ref } from "@/lib/types";

const img = (filename: string): H3Ref => ({ kind: "image", filename });

const data = {
  tabs: [[img("lisa.png"), img("sub/bob.jpg")], [img("lisa.png")], []],
  extra: [img("extra.webp")],
  groups: [{ name: "Rapunzel/Set 1", tabs: [[img("rap.png")], [img("lisa.png")]] }],
  allFiles: ["lisa.png", "sub/bob.jpg", "extra.webp", "rap.png", "vergessen.mp4"],
};

describe("Refs als ZIP", () => {
  it("alle: jeder Tab, Tab Extra, Gruppen und übrige Refs in eigenen Ordnern", () => {
    expect(planRefZip(data, { scope: "all" })).toEqual([
      { zipPath: "Tab 1/lisa.png", filename: "lisa.png" },
      { zipPath: "Tab 1/bob.jpg", filename: "sub/bob.jpg" },
      { zipPath: "Tab 2/lisa.png", filename: "lisa.png" },
      { zipPath: "Tab Extra/extra.webp", filename: "extra.webp" },
      { zipPath: "Gruppe Rapunzel_Set 1/Tab 1/rap.png", filename: "rap.png" },
      { zipPath: "Gruppe Rapunzel_Set 1/Tab 2/lisa.png", filename: "lisa.png" },
      { zipPath: "Ohne Tab/vergessen.mp4", filename: "vergessen.mp4" },
    ]);
  });

  it("ein Tab (0 = Tab Extra)", () => {
    expect(planRefZip(data, { scope: "tab", tab: 2 })).toEqual([{ zipPath: "Tab 2/lisa.png", filename: "lisa.png" }]);
    expect(planRefZip(data, { scope: "tab", tab: 0 })).toEqual([{ zipPath: "Tab Extra/extra.webp", filename: "extra.webp" }]);
    expect(planRefZip(data, { scope: "tab", tab: 9 })).toEqual([]);
  });

  it("gleicher Dateiname im selben Ordner wird nummeriert, gefährliche Namen fallen raus", () => {
    const plan = planRefZip({ tabs: [[img("a/x.png"), img("b/x.png"), img("../böse.png")]], extra: null, groups: [], allFiles: [] }, { scope: "all" });
    expect(plan.map((e) => e.zipPath)).toEqual(["Tab 1/x.png", "Tab 1/2_x.png"]);
  });
});
