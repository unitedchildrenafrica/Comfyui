import { describe, expect, it } from "vitest";
import { addEmbedding, cleanEmbeddingList, hasEmbedding, removeEmbedding, toggleEmbedding, usedEmbeddings } from "@/lib/embeddings";

describe("Embeddings im Prompt", () => {
  it("anhängen: mit Komma, ohne doppeltes Komma, leerer Text", () => {
    expect(addEmbedding("lowres, bad hands", "EasyNegative")).toBe("lowres, bad hands, embedding:EasyNegative");
    expect(addEmbedding("lowres, \n", "EasyNegative")).toBe("lowres, embedding:EasyNegative");
    expect(addEmbedding("", "EasyNegative")).toBe("embedding:EasyNegative");
    expect(addEmbedding("a, embedding:EasyNegative", "EasyNegative")).toBe("a, embedding:EasyNegative");
  });

  it("erkennen: Groß/Klein, Endung, Gewicht, Klammern", () => {
    for (const t of ["embedding:easynegative", "x, embedding:EasyNegative.safetensors", "(embedding:EasyNegative:1.2)", "embedding:EasyNegative:0.8, y", "embedding:EasyNegative."]) {
      expect(hasEmbedding(t, "EasyNegative"), t).toBe(true);
    }
  });

  it("ähnliche Namen werden nicht verwechselt", () => {
    expect(hasEmbedding("embedding:EasyNegativeV2", "EasyNegative")).toBe(false);
    expect(hasEmbedding("embedding:bad-hands-5", "bad-hands")).toBe(false);
    expect(hasEmbedding("embedding:sub/neg", "sub")).toBe(false);
    expect(hasEmbedding("EasyNegative", "EasyNegative")).toBe(false);
    expect(usedEmbeddings("embedding:EasyNegativeV2, embedding:badhandv4", ["EasyNegative", "EasyNegativeV2", "badhandv4"])).toEqual(["EasyNegativeV2", "badhandv4"]);
  });

  it("entfernen: am Anfang, in der Mitte, am Ende, mit Gewicht", () => {
    expect(removeEmbedding("embedding:EasyNegative, lowres", "EasyNegative")).toBe("lowres");
    expect(removeEmbedding("lowres, embedding:EasyNegative, blurry", "EasyNegative")).toBe("lowres, blurry");
    expect(removeEmbedding("lowres, embedding:EasyNegative", "EasyNegative")).toBe("lowres");
    expect(removeEmbedding("lowres, (embedding:EasyNegative:1.2), blurry", "EasyNegative")).toBe("lowres, blurry");
    expect(removeEmbedding("embedding:EasyNegative", "EasyNegative")).toBe("");
    // der Nachbar bleibt
    expect(removeEmbedding("embedding:EasyNegativeV2, embedding:EasyNegative", "EasyNegative")).toBe("embedding:EasyNegativeV2");
    // fremde Klammern bleiben ganz
    expect(removeEmbedding("(lowres, embedding:EasyNegative)", "EasyNegative")).toBe("(lowres)");
  });

  it("umschalten und Namen mit Sonderzeichen", () => {
    const on = toggleEmbedding("1girl", "neg/Fast.Negative (v2)");
    expect(on).toBe("1girl, embedding:neg/Fast.Negative (v2)");
    expect(toggleEmbedding(on, "neg/Fast.Negative (v2)")).toBe("1girl");
  });

  it("Liste von ComfyUI säubern", () => {
    expect(cleanEmbeddingList(["badhandv4", "EasyNegative.safetensors", "sd15\\neg.pt", "badhandv4", "", 5])).toEqual(["badhandv4", "EasyNegative", "sd15/neg"]);
    expect(cleanEmbeddingList({ error: "x" })).toEqual([]);
    expect(cleanEmbeddingList(null)).toEqual([]);
  });
});
