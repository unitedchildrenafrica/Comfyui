import { describe, expect, it } from "vitest";
import { dayKey, dayLabel, safeTimeZone } from "@/lib/days";

describe("Galerie-Tage", () => {
  it("rechnet den Tag in der Zeitzone des Nutzers", () => {
    // 8.12. 23:30 UTC = 9.12. 00:30 in Berlin (Winterzeit)
    const ts = Date.UTC(2026, 11, 8, 23, 30);
    expect(dayKey(ts, "UTC")).toBe("2026-12-08");
    expect(dayKey(ts, "Europe/Berlin")).toBe("2026-12-09");
    // Sommerzeit: 22:30 UTC = 00:30 in Berlin
    expect(dayKey(Date.UTC(2026, 6, 1, 22, 30), "Europe/Berlin")).toBe("2026-07-02");
    expect(dayKey(0, "UTC")).toBe("");
  });

  it("ungültige Zeitzone → UTC", () => {
    expect(safeTimeZone("Mars/Olympus")).toBe("UTC");
    expect(safeTimeZone(undefined)).toBe("UTC");
    expect(safeTimeZone("Europe/Berlin")).toBe("Europe/Berlin");
  });

  it("beschriftet Tage lesbar", () => {
    expect(dayLabel("2026-12-09", "2026-12-09")).toBe("Heute");
    expect(dayLabel("2026-12-08", "2026-12-09")).toBe("Gestern");
    expect(dayLabel("2026-12-07", "2026-12-09")).toBe("Mo 7.12.");
    expect(dayLabel("2026-12-31", "2027-01-01")).toBe("Gestern");
    expect(dayLabel("2025-11-30", "2026-12-09")).toBe("So 30.11.2025");
  });
});
