import { describe, expect, it } from "vitest";
import {
  type CircleRow,
  type CircleStore,
  buildRows,
  circleStats,
  currentCycle,
  cycleIdFor,
  dayTone,
  daysUntil,
  matchesFilter,
  migrateAcks,
  nextTri,
} from "@/lib/circle";
import type { PatreonMember, PatreonTier } from "@/lib/patreon";

const tiers: PatreonTier[] = [
  { id: "ic", title: "Inner Circle", amountCents: 4400 },
  { id: "fan", title: "Fan", amountCents: 500 },
];

function member(over: Partial<PatreonMember> = {}): PatreonMember {
  return {
    id: "m1",
    name: "Mark D",
    email: "mark@example.com",
    status: "active_patron",
    lastCharge: "2026-11-12T08:00:00.000+00:00",
    lastChargeStatus: "Paid",
    nextCharge: "2026-12-12T08:00:00.000+00:00",
    since: "2026-10-12T08:00:00.000+00:00",
    cents: 4400,
    cadence: 1,
    tierIds: ["ic"],
    url: "https://www.patreon.com/user?u=1",
    ...over,
  };
}

const empty = (): CircleStore => ({ people: {}, cycles: {} });
const snap = (members: PatreonMember[]) => ({ tiers, members });

describe("nextTri", () => {
  it("offen → Ja → Nein → offen", () => {
    expect(nextTri(undefined)).toBe("yes");
    expect(nextTri("yes")).toBe("no");
    expect(nextTri("no")).toBeUndefined();
  });
});

describe("cycleIdFor", () => {
  it("bezahlte Abbuchung = ihr Datum", () => {
    expect(cycleIdFor("2026-11-12T08:00:00+00:00", "Paid", [])).toBe("2026-11-12");
  });
  it("abgelehnt: jüngster gespeicherter Zyklus", () => {
    expect(cycleIdFor("2026-11-28T08:00:00+00:00", "Declined", ["2026-09-28", "start", "2026-10-28"])).toBe("2026-10-28");
  });
  it("ausstehend ohne gespeicherten Zyklus oder gar keine Abbuchung: start", () => {
    expect(cycleIdFor("2026-11-28T08:00:00+00:00", "Pending", [])).toBe("start");
    expect(cycleIdFor(null, null, [])).toBe("start");
  });
  it("gespeicherte Zyklen nach der Abbuchung zählen nicht", () => {
    expect(cycleIdFor("2026-11-28T08:00:00+00:00", "Refunded", ["2026-12-28"])).toBe("start");
  });
});

describe("currentCycle", () => {
  it("übernimmt Werte aus start, solange der datierte Zyklus fehlt", () => {
    const s = empty();
    s.cycles.k = { start: { set: "Bombchu", contacted: "yes", updatedAt: 1 } };
    expect(currentCycle(s, "k", "2026-11-12")).toMatchObject({ set: "Bombchu", contacted: "yes" });
    s.cycles.k["2026-11-12"] = { set: "Rosalina", updatedAt: 2 };
    expect(currentCycle(s, "k", "2026-11-12")).toMatchObject({ set: "Rosalina" });
    expect(currentCycle(s, "k", "2026-11-12").contacted).toBeUndefined();
  });
});

describe("buildRows", () => {
  it("neue Zahlung: Zeile wieder offen, alter Monat im Verlauf", () => {
    const s = empty();
    s.cycles.m1 = { "2026-10-12": { contacted: "yes", set: "Bombchu 200", updatedAt: 1 } };
    const [row] = buildRows(snap([member()]), ["ic"], s);
    expect(row.state).toBe("contact");
    expect(row.cycleId).toBe("2026-11-12");
    expect(row.cycle.contacted).toBeUndefined();
    expect(row.history.map((h) => h.cycleId)).toEqual(["2026-10-12"]);
    expect(row.tier).toBe("Inner Circle");
  });

  it("im aktuellen Monat angeschrieben: aktiv", () => {
    const s = empty();
    s.cycles.m1 = { "2026-11-12": { contacted: "yes", updatedAt: 1 } };
    expect(buildRows(snap([member()]), ["ic"], s)[0].state).toBe("active");
  });

  it("Übertrag aus start erscheint nicht doppelt im Verlauf", () => {
    const s = empty();
    s.cycles.m1 = { start: { set: "Bombchu", updatedAt: 1 } };
    const [row] = buildRows(snap([member()]), ["ic"], s);
    expect(row.cycle.set).toBe("Bombchu");
    expect(row.history).toEqual([]);
  });

  it("ehemalig, abgelehnt, ausstehend, andere Stufe", () => {
    const rows = buildRows(
      snap([
        member({ id: "a", status: "former_patron" }),
        member({ id: "b", status: "declined_patron", lastChargeStatus: "Declined" }),
        member({ id: "c", lastChargeStatus: "Pending" }),
        member({ id: "d", tierIds: ["fan"] }),
      ]),
      ["ic"],
      empty(),
    );
    const by = Object.fromEntries(rows.map((r) => [r.key, r.state]));
    expect(by).toEqual({ a: "former", b: "declined", c: "waiting" });
  });

  it("tracked null = alle Stufen", () => {
    expect(buildRows(snap([member({ id: "d", tierIds: ["fan"] })]), null, empty())).toHaveLength(1);
  });

  it("Hand-Mitglied: aktiv nach Zyklus, beendet = ehemalig", () => {
    const s = empty();
    s.people.m_x = { discord: "falcon", manual: { name: "Falcon", cents: 4400, yearly: true, lastCharge: "2025-06-15", nextCharge: "2027-06-15" } };
    s.people.m_y = { manual: { name: "Weg", ended: true } };
    const rows = buildRows(null, null, s);
    const f = rows.find((r) => r.key === "m_x")!;
    expect(f).toMatchObject({ source: "manual", name: "Falcon", state: "contact", cycleId: "2025-06-15", discord: "falcon", monthlyCents: 4400, yearly: true });
    expect(rows.find((r) => r.key === "m_y")!.state).toBe("former");
  });

  it("Betrag pro Monat: jährliche Patreon-Zahler durch 12", () => {
    const rows = buildRows(snap([member({ id: "y", cadence: 12, cents: 52800 }), member({ id: "mo" })]), ["ic"], empty());
    expect(Object.fromEntries(rows.map((r) => [r.key, r.monthlyCents]))).toEqual({ y: 4400, mo: 4400 });
  });

  it("Sortierung: anschreiben zuerst, dann nächste Zahlung, dann Name", () => {
    const s = empty();
    s.cycles.late = { "2026-11-12": { contacted: "yes", updatedAt: 1 } };
    s.cycles.soon = { "2026-11-12": { contacted: "yes", updatedAt: 1 } };
    const rows = buildRows(
      snap([
        member({ id: "late", name: "B", nextCharge: "2026-12-20T00:00:00Z" }),
        member({ id: "soon", name: "C", nextCharge: "2026-12-01T00:00:00Z" }),
        member({ id: "todo", name: "Z", nextCharge: "2026-12-30T00:00:00Z" }),
      ]),
      ["ic"],
      s,
    );
    expect(rows.map((r) => r.key)).toEqual(["todo", "soon", "late"]);
  });
});

describe("Tage bis Zahlung", () => {
  it("Kalendertage in lokaler Zeit", () => {
    expect(daysUntil("2026-12-12T08:00:00.000+00:00", new Date(2026, 10, 26, 23, 0))).toBe(16);
    expect(daysUntil("2026-11-20", new Date(2026, 10, 26, 12, 0))).toBe(-6);
    expect(daysUntil(null, new Date())).toBeNull();
  });
  it("Ampel", () => {
    expect([-3, 7, 8, 14, 15, null].map(dayTone)).toEqual(["red", "red", "orange", "orange", "green", null]);
  });
});

describe("Filter und Kennzahlen", () => {
  const now = new Date(2026, 10, 26, 12, 0);
  const row = (over: Partial<CircleRow>): CircleRow => ({ ...buildRows(snap([member()]), ["ic"], empty())[0], ...over });

  it("Filter", () => {
    expect(matchesFilter(row({ cycle: { contacted: "yes", updatedAt: 1 } }), "answer", now)).toBe(true);
    expect(matchesFilter(row({ cycle: { contacted: "yes", answer: "yes", updatedAt: 1 } }), "answer", now)).toBe(false);
    expect(matchesFilter(row({ cycle: { set: "Bombchu", updatedAt: 1 } }), "deliver", now)).toBe(true);
    expect(matchesFilter(row({ cycle: { set: "Bombchu", hasIt: "yes", updatedAt: 1 } }), "deliver", now)).toBe(false);
    expect(matchesFilter(row({ cycle: { set: "  ", updatedAt: 1 } }), "deliver", now)).toBe(false);
    // „Zahlt bald“ = schon angeschrieben und die nächste Zahlung kommt in 0–7 Tagen
    expect(matchesFilter(row({ state: "active", nextCharge: "2026-12-01" }), "soon", now)).toBe(true);
    expect(matchesFilter(row({ state: "active", nextCharge: "2026-12-12" }), "soon", now)).toBe(false);
    expect(matchesFilter(row({ state: "former" }), "all", now)).toBe(false);
    expect(matchesFilter(row({ state: "former" }), "former", now)).toBe(true);
    expect(matchesFilter(row({ state: "contact" }), "contact", now)).toBe(true);
    expect(matchesFilter(row({ state: "declined" }), "declined", now)).toBe(true);
  });

  it("Kennzahlen zählen nur aktive", () => {
    const stats = circleStats([
      row({ state: "contact", monthlyCents: 4400 }),
      row({ state: "active", monthlyCents: 3400, cycle: { contacted: "yes", set: "X", updatedAt: 1 } }),
      row({ state: "declined", monthlyCents: 4400 }),
      row({ state: "former", monthlyCents: 4400 }),
    ]);
    expect(stats).toEqual({ active: 2, monthlyCents: 7800, toContact: 1, waitingAnswer: 1, toDeliver: 1 });
  });
});

describe("migrateAcks", () => {
  it("übernimmt alte Häkchen genau einmal", () => {
    const once = migrateAcks(empty(), { m1: "2026-11-12T08:00:00.000+00:00" });
    expect(once.acksMigrated).toBe(true);
    expect(once.cycles.m1["2026-11-12"].contacted).toBe("yes");
    once.cycles.m1["2026-11-12"].contacted = "no"; // danach vom Nutzer geändert
    const twice = migrateAcks(once, { m1: "2026-11-12T08:00:00.000+00:00" });
    expect(twice.cycles.m1["2026-11-12"].contacted).toBe("no");
  });
});

describe("Schlussprüfung: start nur in den ersten Zahlungsmonat", () => {
  it("zweite Zahlung beginnt offen, auch wenn es einen start-Eintrag gibt", () => {
    const s = empty();
    s.cycles.m1 = { start: { contacted: "yes", set: "Bombchu", updatedAt: 1 }, "2026-11-12": { hasIt: "yes", updatedAt: 2 } };
    const [row] = buildRows(snap([member({ lastCharge: "2026-12-12T08:00:00.000+00:00" })]), ["ic"], s);
    expect(row.cycleId).toBe("2026-12-12");
    expect(row.cycle.contacted).toBeUndefined();
    expect(row.cycle.set).toBeUndefined();
    expect(row.state).toBe("contact");
  });
});

describe("Schlussprüfung: stabile Reihenfolge beim Tippen", () => {
  it("behält bekannte Zeilen an ihrem Platz, neue kommen ans Ende, weggefallene raus", async () => {
    const { stableOrder } = await import("@/lib/circle");
    expect(stableOrder(["a", "b", "c"], ["b", "c", "a", "d"])).toEqual(["a", "b", "c", "d"]);
    expect(stableOrder(["a", "b", "c"], ["c", "a"])).toEqual(["a", "c"]);
    expect(stableOrder([], ["x", "y"])).toEqual(["x", "y"]);
  });
});

describe("Discord-Namen automatisch", () => {
  it("eigener Name gewinnt, sonst der von Discord (markiert)", () => {
    const s = empty();
    s.people.a = { discord: "selbst_getippt" };
    const rows = buildRows(
      snap([member({ id: "a", discordId: "111111111111111111" }), member({ id: "b", discordId: "222222222222222222" }), member({ id: "c", discordId: null })]),
      ["ic"],
      s,
      { "111111111111111111": "agnikai", "222222222222222222": "vibes" },
    );
    const by = Object.fromEntries(rows.map((r) => [r.key, [r.discord, r.discordAuto]]));
    expect(by).toEqual({ a: ["selbst_getippt", false], b: ["vibes", true], c: ["", false] });
  });
});

describe("Patreon-Stand neu abfragen", () => {
  it("fehlt, ist älter als 1 h oder stammt von vor dem Discord-Update", async () => {
    const { needsPatreonSync } = await import("@/lib/patreon");
    const now = Date.UTC(2026, 10, 26, 12);
    expect(needsPatreonSync(null, now)).toBe(true);
    expect(needsPatreonSync({ syncedAt: now - 2 * 3600_000, members: [{ discordId: null }] }, now)).toBe(true);
    expect(needsPatreonSync({ syncedAt: now - 60_000, members: [{ discordId: null }, { discordId: "1" }] }, now)).toBe(false);
    // alter Stand: Feld discordId gibt es noch gar nicht → sofort neu holen
    expect(needsPatreonSync({ syncedAt: now - 60_000, members: [{}, {}] }, now)).toBe(true);
    expect(needsPatreonSync({ syncedAt: now - 60_000, members: [] }, now)).toBe(false);
  });

  it("jede Zeile weiß, ob Discord bei Patreon verbunden ist", () => {
    const rows = buildRows(snap([member({ id: "a", discordId: "111111111111111111" }), member({ id: "b", discordId: null })]), ["ic"], empty());
    expect(Object.fromEntries(rows.map((r) => [r.key, r.discordLinked]))).toEqual({ a: true, b: false });
  });
});

describe("Countdown bis zum Abhaken", () => {
  const now = new Date(2026, 10, 28, 12, 0);

  it("bezahlt, aber noch nicht angeschrieben: zählt ab dem Zahltag ins Minus", async () => {
    const { dueDate } = await import("@/lib/circle");
    // Zahlung vor 2 Tagen (26.11.), noch nicht angeschrieben → -2 statt Tage bis 26.12.
    const [row] = buildRows(snap([member({ lastCharge: "2026-11-26T08:00:00.000+00:00", nextCharge: "2026-12-26T08:00:00.000+00:00" })]), ["ic"], empty());
    expect(row.state).toBe("contact");
    expect(daysUntil(dueDate(row), now)).toBe(-2);
    // am Zahltag selbst: 0
    const [today] = buildRows(snap([member({ lastCharge: "2026-11-28T08:00:00.000+00:00", nextCharge: "2026-12-28T08:00:00.000+00:00" })]), ["ic"], empty());
    expect(daysUntil(dueDate(today), now)).toBe(0);
  });

  it("nach dem Abhaken: Tage bis zur nächsten Zahlung", async () => {
    const { dueDate } = await import("@/lib/circle");
    const s = empty();
    s.cycles.m1 = { "2026-11-26": { contacted: "yes", updatedAt: 1 } };
    const [row] = buildRows(snap([member({ lastCharge: "2026-11-26T08:00:00.000+00:00", nextCharge: "2026-12-26T08:00:00.000+00:00" })]), ["ic"], s);
    expect(row.state).toBe("active");
    expect(daysUntil(dueDate(row), now)).toBe(28);
  });

  it("„Zahlt bald“ zählt Überfällige nicht mit, Sortierung: am längsten offen zuerst", () => {
    const rows = buildRows(
      snap([
        member({ id: "neu", name: "A", lastCharge: "2026-11-27T08:00:00.000+00:00", nextCharge: "2026-12-27T08:00:00.000+00:00" }),
        member({ id: "alt", name: "B", lastCharge: "2026-11-20T08:00:00.000+00:00", nextCharge: "2026-12-20T08:00:00.000+00:00" }),
      ]),
      ["ic"],
      empty(),
    );
    expect(rows.map((r) => r.key)).toEqual(["alt", "neu"]);
    expect(rows.some((r) => matchesFilter(r, "soon", now))).toBe(false);
  });
});

describe("Start grün: bisherige Mitglieder zählen erst ab der nächsten Zahlung", () => {
  const now = new Date(2026, 10, 29, 12, 0);

  it("Startwert: wer beim Einführen schon gezahlt hatte, zählt grün bis zur nächsten Zahlung", async () => {
    const { settleBaseline, dueDate } = await import("@/lib/circle");
    const m = member({ lastCharge: "2026-11-20T08:00:00.000+00:00", nextCharge: "2026-12-20T08:00:00.000+00:00" });
    const before = buildRows(snap([m]), ["ic"], empty(), {}, now.getTime());
    expect(before[0].state).toBe("contact");
    const settled = settleBaseline(empty(), snap([m]), ["ic"]);
    expect(settled.baselineDone).toBe(true);
    const [row] = buildRows(snap([m]), ["ic"], settled, {}, now.getTime());
    expect(row.state).toBe("active");
    expect(row.cycle.contacted).toBeUndefined(); // nichts erfunden: „Angeschrieben“ bleibt offen
    expect(daysUntil(dueDate(row), now)).toBe(21);
    // nur einmal: zweiter Aufruf ändert nichts
    expect(settleBaseline(settled, snap([m]), ["ic"])).toBe(settled);
  });

  it("nächste Zahlung kommt, nicht abgehakt → ab 0 ins Minus", async () => {
    const { settleBaseline, dueDate } = await import("@/lib/circle");
    const settled = settleBaseline(empty(), snap([member({ lastCharge: "2026-10-20T08:00:00.000+00:00" })]), ["ic"]);
    const [row] = buildRows(snap([member({ lastCharge: "2026-11-20T08:00:00.000+00:00", nextCharge: "2026-12-20T08:00:00.000+00:00" })]), ["ic"], settled, {}, now.getTime());
    expect(row.state).toBe("contact");
    expect(daysUntil(dueDate(row), now)).toBe(-9);
  });
});

describe("Lange nicht gezahlt = ehemalig", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  it("monatlich: letzte Zahlung über 2 Monate her → ehemalig, auch wenn Patreon noch aktiv/abgelehnt sagt", () => {
    const rows = buildRows(
      snap([
        member({ id: "alt", status: "active_patron", lastCharge: "2026-08-01T08:00:00.000+00:00" }),
        member({ id: "abgelehnt_alt", status: "declined_patron", lastChargeStatus: "Declined", lastCharge: "2026-07-15T08:00:00.000+00:00" }),
        member({ id: "abgelehnt_neu", status: "declined_patron", lastChargeStatus: "Declined", lastCharge: "2026-11-25T08:00:00.000+00:00" }),
        member({ id: "ok", lastCharge: "2026-10-30T08:00:00.000+00:00" }),
        member({ id: "jahr", cadence: 12, cents: 52800, lastCharge: "2026-02-01T08:00:00.000+00:00" }),
      ]),
      ["ic"],
      empty(),
      {},
      now,
    );
    expect(Object.fromEntries(rows.map((r) => [r.key, r.state === "former"]))).toEqual({ alt: true, abgelehnt_alt: true, abgelehnt_neu: false, ok: false, jahr: false });
  });
});
