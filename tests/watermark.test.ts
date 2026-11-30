import { describe, expect, it } from "vitest";
import { DEFAULT_WATERMARK, cleanWatermarkSettings, placeWatermark } from "@/lib/watermark";

const img = { w: 1000, h: 1500 };
const logo = { w: 400, h: 200 };
const s = (over = {}) => ({ ...DEFAULT_WATERMARK, ...over });

describe("Wasserzeichen: Größe und Position", () => {
  it("Standard wie im Programm: 13 % der längsten Seite, oben links, Versatz 5/5", () => {
    expect(DEFAULT_WATERMARK).toMatchObject({ size: "proportional", percent: 13, relativeTo: "longest", anchor: "top-left", offsetX: 5, offsetY: 5, opacity: 75, ignoreAlpha: false });
    // längste Logo-Seite = 13 % von 1500 = 195
    expect(placeWatermark(img, logo, s())).toEqual({ width: 195, height: 98, left: 5, top: 5, tile: false });
  });

  it("relativ zu kürzester Seite, Breite, Höhe", () => {
    expect(placeWatermark(img, logo, s({ relativeTo: "shortest", percent: 10 })).width).toBe(100);
    expect(placeWatermark(img, logo, s({ relativeTo: "width", percent: 10 })).width).toBe(100);
    expect(placeWatermark(img, logo, s({ relativeTo: "height", percent: 10 })).width).toBe(150);
  });

  it("Ankerpunkte: Versatz zeigt vom Rand nach innen, Mitte verschiebt", () => {
    expect(placeWatermark(img, logo, s({ anchor: "bottom-right" }))).toMatchObject({ left: 1000 - 5 - 195, top: 1500 - 5 - 98 });
    expect(placeWatermark(img, logo, s({ anchor: "top-right" }))).toMatchObject({ left: 1000 - 5 - 195, top: 5 });
    expect(placeWatermark(img, logo, s({ anchor: "center", offsetX: 0, offsetY: 0 }))).toMatchObject({ left: Math.round((1000 - 195) / 2), top: Math.round((1500 - 98) / 2) });
    expect(placeWatermark(img, logo, s({ anchor: "bottom", offsetX: 10, offsetY: 5 }))).toMatchObject({ left: Math.round((1000 - 195) / 2) + 10, top: 1500 - 5 - 98 });
  });

  it("Anpassen, Strecken, Gekachelt", () => {
    expect(placeWatermark(img, logo, s({ size: "fit" }))).toMatchObject({ width: 1000, height: 500, left: 0, tile: false });
    expect(placeWatermark(img, logo, s({ size: "stretch" }))).toEqual({ width: 1000, height: 1500, left: 0, top: 0, tile: false });
    expect(placeWatermark(img, logo, s({ size: "tile" }))).toMatchObject({ width: 195, height: 98, tile: true });
  });

  it("zu groß wird ins Bild geklemmt, nie kleiner als 1 px", () => {
    const big = placeWatermark(img, logo, s({ percent: 100, relativeTo: "longest" }));
    expect(big.width).toBeLessThanOrEqual(1000);
    expect(big.left + big.width).toBeLessThanOrEqual(1000);
    expect(big.top + big.height).toBeLessThanOrEqual(1500);
    const tiny = placeWatermark({ w: 20, h: 20 }, { w: 1000, h: 10 }, s({ percent: 1 }));
    expect(tiny.width).toBeGreaterThanOrEqual(1);
    expect(tiny.height).toBeGreaterThanOrEqual(1);
  });

  it("Einstellungen säubern: Unsinn → Standard, Grenzen eingehalten", () => {
    expect(cleanWatermarkSettings(null)).toEqual(DEFAULT_WATERMARK);
    expect(cleanWatermarkSettings({ size: "quatsch", anchor: "irgendwo", percent: 500, opacity: -3, offsetX: "x", file: "../böse.png" })).toMatchObject({
      size: "proportional",
      anchor: "top-left",
      percent: 100,
      opacity: 0,
      offsetX: 5,
      file: null,
    });
    expect(cleanWatermarkSettings({ file: "logo_1.png", ignoreAlpha: true, opacity: 50 })).toMatchObject({ file: "logo_1.png", ignoreAlpha: true, opacity: 50 });
  });
});
