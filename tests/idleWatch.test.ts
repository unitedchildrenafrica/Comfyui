import { describe, expect, it } from "vitest";
// @ts-expect-error – reines JS-Skript für den Pod
import { WARN_BEFORE_MS, lastJobTime, limitFromEnv, step } from "../pod/idle-watch.mjs";

const H = 3600_000;
const LIMIT = 3 * H;
const t0 = 1_800_000_000_000;
const idle = { busy: false, lastJobAt: null };

/** Wächter über eine Folge von Minuten laufen lassen, liefert die erste Aktion ≠ none je Minute */
function run(minutes: number, obsAt: (min: number) => { busy: boolean; lastJobAt: number | null }) {
  let state = { lastActive: t0, warned: false };
  const actions: { min: number; action: string }[] = [];
  for (let m = 1; m <= minutes; m++) {
    const r = step(state, obsAt(m), t0 + m * 60_000, LIMIT);
    state = r.state;
    if (r.action !== "none") actions.push({ min: m, action: r.action });
  }
  return actions;
}

describe("Auto-Löschen nach 3 h ohne Job", () => {
  it("frischer Pod ohne Jobs: Warnung 15 min vorher (einmal), Löschen nach 3 h", () => {
    const a = run(185, () => idle);
    expect(a[0]).toEqual({ min: 180 - WARN_BEFORE_MS / 60_000, action: "warn" });
    expect(a.filter((x) => x.action === "warn")).toHaveLength(1);
    expect(a[1]).toEqual({ min: 180, action: "delete" });
  });

  it("laufender/wartender Job setzt die Uhr zurück", () => {
    const a = run(300, (m) => ({ busy: m === 120, lastJobAt: null }));
    expect(a.find((x) => x.action === "delete")?.min).toBe(300);
  });

  it("kurzer Job zwischen zwei Prüfungen zählt über die Fertig-Zeit aus /history", () => {
    // Job lief kurz und war bei Minute 100,5 fertig – keine Prüfung sah ihn laufen
    const a = run(400, (m) => ({ busy: false, lastJobAt: m >= 101 ? t0 + 100.5 * 60_000 : null }));
    expect(a.find((x) => x.action === "delete")?.min).toBe(281);
  });

  it("nach einer Warnung: neuer Job → wieder normal, später erneut Warnung", () => {
    const a = run(400, (m) => ({ busy: m === 170, lastJobAt: null }));
    expect(a.slice(0, 3).map((x) => x.action)).toEqual(["warn", "warn", "delete"]);
    expect(a[2].min).toBe(350);
  });

  it("Zeit aus der Zukunft (falsche Uhr) zählt nicht", () => {
    const a = run(181, () => ({ busy: false, lastJobAt: t0 + 100 * H }));
    expect(a.find((x) => x.action === "delete")).toEqual({ min: 180, action: "delete" });
  });

  it("Stunden aus der Umgebung", () => {
    expect(limitFromEnv(undefined)).toBe(3 * H);
    expect(limitFromEnv("")).toBe(3 * H);
    expect(limitFromEnv("1,5")).toBe(1.5 * H);
    expect(limitFromEnv("0")).toBeNull();
    expect(limitFromEnv("aus")).toBeNull();
  });

  it("letzte Job-Zeit aus /history", () => {
    const h = {
      abc: { status: { messages: [["execution_start", { timestamp: 100 }], ["execution_success", { timestamp: 250 }]] } },
    };
    expect(lastJobTime(h)).toBe(250);
    expect(lastJobTime({})).toBeNull();
    expect(lastJobTime(null)).toBeNull();
  });
});
