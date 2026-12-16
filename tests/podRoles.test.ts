import { describe, expect, it } from "vitest";
import { type PodInfo, assignRoles, cleanPodId, leastLoaded, spreadPods, toKind } from "@/lib/podRoles";

const now = 1_000_000_000;
const pod = (id: string, kind: PodInfo["kind"], extra: Partial<PodInfo> = {}): PodInfo => ({
  id,
  url: `https://${id}.example`,
  kind,
  registeredAt: now - 60_000,
  lastSeen: now - 10_000,
  ...extra,
});

describe("Pod-Rollen", () => {
  it("ein Pod macht beides – egal welches Setup", () => {
    for (const k of ["alles", "bilder", "video"] as const) expect(assignRoles([pod("a", k)], now)).toEqual({ bild: "a", video: "a" });
  });

  it("alter Pod „alles“ + neuer Pod „bilder“ → Video bleibt, Bilder gehen auf den neuen", () => {
    expect(assignRoles([pod("alt", "alles", { registeredAt: now - 3_600_000 }), pod("neu", "bilder")], now)).toEqual({ bild: "neu", video: "alt" });
  });

  it("zwei Pods „alles“: der ältere macht Video, der neuere Bilder", () => {
    expect(assignRoles([pod("b", "alles", { registeredAt: now - 1000 }), pod("a", "alles", { registeredAt: now - 5000 })], now)).toEqual({ bild: "b", video: "a" });
  });

  it("Pod „video“ + Pod „alles“ → alles macht Bilder", () => {
    expect(assignRoles([pod("x", "alles", { registeredAt: now - 9000 }), pod("v", "video")], now)).toEqual({ bild: "x", video: "v" });
  });

  it("festgelegte Rollen haben Vorrang", () => {
    const pods = [pod("alt", "alles", { registeredAt: now - 9000, pin: "bild" }), pod("neu", "alles", { pin: "video" })];
    expect(assignRoles(pods, now)).toEqual({ bild: "alt", video: "neu" });
  });

  it("getrennte Pods werden ignoriert – der verbleibende macht dann beides", () => {
    const pods = [pod("alt", "alles"), pod("weg", "bilder", { lastSeen: now - 10 * 60_000 })];
    expect(assignRoles(pods, now)).toEqual({ bild: "alt", video: "alt" });
    expect(assignRoles([], now)).toEqual({ bild: null, video: null });
  });

  it("Kennung und Setup-Art aus der Anmeldung werden abgesichert", () => {
    expect(cleanPodId("C.60989969")).toBe("C.60989969");
    expect(cleanPodId(undefined)).toBe("legacy");
    expect(cleanPodId("../x")).toBe("legacy");
    expect(toKind("bilder")).toBe("bilder");
    expect(toKind("quatsch")).toBe("alles");
  });
});

describe("Pod-Anmeldung", () => {
  it("merkt sich mehrere Pods, übernimmt alte pod.json, Rollen bleiben bei spätem Lebenszeichen stabil", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "pods-"));
    process.env.DATA_DIR = dir;
    writeFileSync(path.join(dir, "pod.json"), JSON.stringify({ url: "https://alt.example", gpu: "RTX 4090", registeredAt: 1, lastSeen: Date.now() }));
    (globalThis as { __pods?: unknown }).__pods = undefined;
    const pl = await import("@/lib/server/podLink");
    expect(pl.getPods().map((p) => [p.id, p.kind])).toEqual([["legacy", "alles"]]);
    await pl.registerPod({ id: "neu", url: "https://neu.example", kind: "bilder" });
    expect(pl.podRoles()).toEqual({ bild: "neu", video: "legacy" });
    // gleiche Kennung, neue Adresse → kein zweiter Eintrag
    const again = await pl.registerPod({ id: "neu", url: "https://neu2.example", kind: "bilder" });
    expect(again.changed).toBe(true);
    expect(pl.getPods()).toHaveLength(2);
    // Lebenszeichen des alten Pods kommt spät (60 s + Selbsttest) → er bleibt, Rollen bleiben stabil
    pl.getPod("legacy")!.lastSeen = Date.now() - 80_000;
    const since = pl.getPod("legacy")!.registeredAt;
    await pl.registerPod({ id: "neu", url: "https://neu2.example", kind: "bilder" });
    expect(pl.getPods().map((p) => p.id).sort()).toEqual(["legacy", "neu"]);
    expect(pl.podRoles()).toEqual({ bild: "neu", video: "legacy" });
    await pl.registerPod({ id: "legacy", url: "https://alt.example", kind: "alles" });
    expect(pl.getPod("legacy")!.registeredAt).toBe(since);
    expect(pl.podRoles()).toEqual({ bild: "neu", video: "legacy" });
    // erst nach 3 Minuten ohne Lebenszeichen gilt er als getrennt → der andere macht beides
    pl.getPod("legacy")!.lastSeen = Date.now() - 4 * 60_000;
    expect(pl.podRoles()).toEqual({ bild: "neu", video: "neu" });
    pl.getPod("legacy")!.lastSeen = Date.now();
    // Kontext: withRole wählt den Pod, comfyUrl folgt
    const { config } = await import("@/lib/server/config");
    process.env.SERVER_MODE = "1";
    expect(pl.withRole("video", () => config.comfyUrl)).toBe("https://alt.example");
    expect(pl.withRole("bild", () => config.comfyUrl)).toBe("https://neu2.example");
    delete process.env.SERVER_MODE;
  });
});

describe("Auto-Löschen im Lebenszeichen", async () => {
  const { cleanAutoDelete, autoDeleteText } = await import("@/lib/podRoles");
  it("übernimmt nur saubere Angaben", () => {
    expect(cleanAutoDelete({ enabled: true, deadline: now + 3_600_000, limitMs: 10_800_000 })).toEqual({ enabled: true, at: now + 3_600_000, limitMs: 10_800_000 });
    expect(cleanAutoDelete({ enabled: false, reason: "kein Vast-Schlüssel" })).toEqual({ enabled: false, at: null, limitMs: null, reason: "kein Vast-Schlüssel" });
    expect(cleanAutoDelete(null)).toBeNull();
    expect(cleanAutoDelete("x")).toBeNull();
    expect(cleanAutoDelete({ enabled: true, deadline: "bald" })).toEqual({ enabled: true, at: null, limitMs: null });
    expect(cleanAutoDelete({ enabled: false, reason: "x".repeat(500) })?.reason).toHaveLength(120);
  });
  it("Text für die Anzeige", () => {
    expect(autoDeleteText({ enabled: true, at: now + (2 * 60 + 41) * 60_000, limitMs: 10_800_000 }, now)).toBe("Wird in 2 h 41 min automatisch gelöscht, wenn bis dahin nichts generiert wird.");
    expect(autoDeleteText({ enabled: true, at: now + 9 * 60_000, limitMs: 10_800_000 }, now)).toBe("Wird in 9 min automatisch gelöscht, wenn bis dahin nichts generiert wird.");
    expect(autoDeleteText({ enabled: true, at: now - 1000, limitMs: 10_800_000 }, now)).toBe("Wird gerade automatisch gelöscht (3 h ohne Job).");
    expect(autoDeleteText({ enabled: false, at: null, limitMs: null }, now)).toBe("Auto-Löschen ist aus.");
    expect(autoDeleteText({ enabled: false, at: null, limitMs: null, reason: "kein Vast-Schlüssel" }, now)).toBe("Auto-Löschen ist aus (kein Vast-Schlüssel).");
    expect(autoDeleteText(null, now)).toBeNull();
  });
});

describe("Batch auf mehrere Pods verteilen", () => {
  const now = 1_800_000_000_000;
  const pod = (id: string, kind: PodInfo["kind"], over: Partial<PodInfo> = {}): PodInfo => ({ id, url: `https://${id}`, kind, registeredAt: now - 1000, lastSeen: now, ...over });

  it("zwei „alles“-Pods: beide für Bilder und für Videos, der Pod der Rolle zuerst", () => {
    const pods = [pod("alt", "alles", { registeredAt: now - 9000 }), pod("neu", "alles")];
    expect(assignRoles(pods, now)).toEqual({ bild: "neu", video: "alt" });
    expect(spreadPods(pods, "video", now)).toEqual(["alt", "neu"]);
    expect(spreadPods(pods, "bild", now)).toEqual(["neu", "alt"]);
  });

  it("ein reiner Bilder-Pod bekommt keine Videos, ein reiner Video-Pod keine Bilder", () => {
    const pods = [pod("v", "video", { registeredAt: now - 9000 }), pod("b", "bilder"), pod("a", "alles", { registeredAt: now - 500 })];
    expect(spreadPods(pods, "video", now)).toEqual(["v", "a"]);
    expect(spreadPods(pods, "bild", now)).toEqual(["b", "a"]);
  });

  it("von Hand auf die andere Rolle festgelegt oder getrennt → nicht dabei", () => {
    const pods = [pod("a", "alles", { registeredAt: now - 9000 }), pod("b", "alles", { pin: "bild" }), pod("weg", "alles", { lastSeen: now - 10 * 60_000 })];
    expect(spreadPods(pods, "video", now)).toEqual(["a"]);
    expect(spreadPods(pods, "bild", now)).toEqual(["b", "a"]);
  });

  it("ein einziger Pod: nur er (kein Verteilen), keiner verbunden: leer", () => {
    expect(spreadPods([pod("a", "bilder")], "video", now)).toEqual(["a"]);
    expect(spreadPods([], "bild", now)).toEqual([]);
  });

  it("nächster Job geht an die kürzeste Schlange; bei Gleichstand an den vorderen; ausgefallene zählen nicht", () => {
    const a = { id: "a", load: 0, queued: 0 } as { id: string; load: number; queued: number; dead?: string };
    const b = { id: "b", load: 0, queued: 0 } as typeof a;
    const order: string[] = [];
    for (let i = 0; i < 6; i++) {
      const l = leastLoaded([a, b])!;
      l.queued++;
      order.push(l.id);
    }
    expect(order).toEqual(["a", "b", "a", "b", "a", "b"]);
    // b hat schon 3 wartende Jobs → a holt erst auf
    const c = { id: "c", load: 0, queued: 0 } as typeof a;
    const d = { id: "d", load: 3, queued: 0 } as typeof a;
    const order2: string[] = [];
    for (let i = 0; i < 6; i++) {
      const l = leastLoaded([c, d])!;
      l.queued++;
      order2.push(l.id);
    }
    expect(order2).toEqual(["c", "c", "c", "c", "d", "c"]);
    c.dead = "Modell fehlt";
    expect(leastLoaded([c, d])).toBe(d);
    d.dead = "weg";
    expect(leastLoaded([c, d])).toBeNull();
  });
});
