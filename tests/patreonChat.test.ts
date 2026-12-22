import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PatreonMember, findPatreonMember, patreonChatUrl } from "@/lib/patreon";

// „Zum Chat“: aus dem Kundennamen am Set den Patreon-Chat des Kunden finden.
// Adresse eines Chats bei Patreon: /messages/<Kampagne>-<User-Nummer des Mitglieds>

const member = (p: Partial<PatreonMember>): PatreonMember => ({
  id: "m",
  name: "?",
  email: "",
  status: "active_patron",
  lastCharge: null,
  lastChargeStatus: null,
  nextCharge: null,
  since: null,
  cents: 0,
  cadence: 1,
  tierIds: [],
  url: null,
  ...p,
});

const members = [
  member({ id: "m1", name: "Max Mustermann", email: "max@example.com", userId: "1001", url: "https://www.patreon.com/maxi" }),
  member({ id: "m2", name: "joe92", email: "Joe@Example.com", userId: "1002" }),
  // alter Stand ohne userId: die Nummer steckt noch in der Profil-Adresse
  member({ id: "m3", name: "Alt Gespeichert", userId: undefined, url: "https://www.patreon.com/user?u=1003" }),
  // zweimal derselbe Name: einer zahlt gerade, einer ist ehemalig
  member({ id: "m4", name: "Sam", userId: "1004", status: "former_patron" }),
  member({ id: "m5", name: "Sam", userId: "1005" }),
  // zweimal derselbe Name, beide aktiv → nicht eindeutig
  member({ id: "m6", name: "Alex", userId: "1006" }),
  member({ id: "m7", name: "Alex", userId: "1007", email: "alex7@example.com" }),
  member({ id: "m8", name: "Ohne Nummer", userId: null, url: "https://www.patreon.com/ohnenummer" }),
];
const idOf = (q: string) => findPatreonMember(members, q)?.id ?? null;

describe("Kunde bei Patreon finden", () => {
  it("Name, E-Mail oder Patreon-Kürzel – Groß/Klein und Leerzeichen egal", () => {
    expect(idOf("Max Mustermann")).toBe("m1");
    expect(idOf("  max   mustermann ")).toBe("m1");
    expect(idOf("MAX@example.com")).toBe("m1");
    expect(idOf("maxi")).toBe("m1");
    expect(idOf("@maxi")).toBe("m1");
    expect(idOf("joe@example.com")).toBe("m2");
    expect(idOf("Alt Gespeichert")).toBe("m3");
  });

  it("nichts Halbes: unbekannt, leer oder nur ein Teil des Namens → kein Treffer", () => {
    expect(idOf("")).toBeNull();
    expect(idOf("Max")).toBeNull();
    expect(idOf("Unbekannt")).toBeNull();
    expect(idOf("Ohne Nummer")).toBeNull();
  });

  it("gleicher Name mehrfach: der eine, der gerade zahlt – sonst lieber kein Treffer als der falsche Chat", () => {
    expect(idOf("Sam")).toBe("m5");
    expect(idOf("Alex")).toBeNull();
    expect(idOf("alex7@example.com")).toBe("m7");
  });

  it("baut die Chat-Adresse aus Kampagne und User-Nummer", () => {
    expect(patreonChatUrl("555", members[0])).toBe("https://www.patreon.com/messages/555-1001?mode=campaign&tab=direct-messages");
    expect(patreonChatUrl("555", members[2])).toBe("https://www.patreon.com/messages/555-1003?mode=campaign&tab=direct-messages");
    expect(patreonChatUrl("555", members[7])).toBeNull();
    expect(patreonChatUrl("keine-zahl", members[0])).toBeNull();
  });
});

// --- im Check-Tab und bei den Mega-Uploads --------------------------------------------------
const root = mkdtempSync(path.join(tmpdir(), "patreonchat-"));
const data = path.join(root, "data");
const getJson = async (mod: { GET: (req: NextRequest) => Promise<Response> }, url: string) => (await (await mod.GET(new NextRequest(url))).json()) as Record<string, any>;
const post = async (mod: { POST: (req: NextRequest) => Promise<Response> }, url: string, json: unknown) =>
  (await (await mod.POST(new NextRequest(url, { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }))).json()) as Record<string, any>;

beforeAll(() => {
  process.env.DATA_DIR = data;
  process.env.OUTPUT_DIR = path.join(root, "output");
  process.env.MEGA_FAKE_DIR = path.join(root, "mega");
  delete process.env.PATREON_ACCESS_TOKEN;
  delete process.env.PATREON_REFRESH_TOKEN;
  for (const [set, customer] of [
    ["ahri", "max@example.com"],
    ["peach", "Unbekannt"],
    ["zelda", ""],
  ]) {
    mkdirSync(path.join(data, "check", set), { recursive: true });
    writeFileSync(path.join(data, "check", set, "bild.png"), "x");
    writeFileSync(path.join(data, "check", set, ".state.json"), JSON.stringify({ kept: [], ...(customer ? { customer } : {}) }));
  }
});
afterAll(() => {
  delete process.env.MEGA_FAKE_DIR;
  rmSync(root, { recursive: true, force: true });
});

/** Reihenfolge der Sets hängt vom Dateisystem ab – für den Vergleich nach Namen sortieren */
const byName = (sets: any[]) => sets.map((s) => [s.name, s.chatUrl, s.chatMissing]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

describe("Chat-Adresse in der App", () => {
  it("ohne Patreon-Daten: kein Knopf und auch kein „nicht gefunden“", async () => {
    const check = await import("@/app/api/check/route");
    const { sets } = await getJson(check, "http://x/api/check");
    expect(byName(sets)).toEqual([
      ["ahri", null, false],
      ["peach", null, false],
      ["zelda", null, false],
    ]);
  });

  it("mit Patreon-Daten: Sets zeigen den Chat ihres Kunden bzw. dass er nicht gefunden wurde", async () => {
    writeFileSync(path.join(data, "patreon-members.json"), JSON.stringify({ syncedAt: Date.now(), campaignId: "555", tiers: [], members }));
    const { forgetPatreonChats } = await import("@/lib/server/patreonChat");
    forgetPatreonChats();
    const check = await import("@/app/api/check/route");
    const { sets } = await getJson(check, "http://x/api/check");
    expect(byName(sets)).toEqual([
      ["ahri", "https://www.patreon.com/messages/555-1001?mode=campaign&tab=direct-messages", false],
      ["peach", null, true],
      ["zelda", null, false],
    ]);
  });

  it("Mega-Upload: Chat des Kunden – und ein später korrigierter Name zählt", async () => {
    const mega = await import("@/app/api/mega/route");
    const check = await import("@/app/api/check/route");
    await post(mega, "http://x/api/mega", { action: "login", email: "a@b.de", password: "test" });
    for (const set of ["ahri", "peach"]) {
      const r = await post(mega, "http://x/api/mega", { action: "upload", set, name: set, targetId: "", targetPath: "Cloud" });
      expect(r.upload?.name, JSON.stringify(r)).toBe(set);
    }
    const uploads = async () => Object.fromEntries((await getJson(mega, "http://x/api/mega")).uploads.map((u: any) => [u.name, u]));
    let u = await uploads();
    expect([u.ahri.customer, u.ahri.chatUrl, u.ahri.chatMissing]).toEqual(["max@example.com", "https://www.patreon.com/messages/555-1001?mode=campaign&tab=direct-messages", false]);
    expect([u.peach.customer, u.peach.chatUrl, u.peach.chatMissing]).toEqual(["Unbekannt", null, true]);

    // Tippfehler im Check korrigiert → der schon fertige Upload zeigt den richtigen Kunden und Chat
    await post(check, "http://x/api/check", { action: "customer", set: "peach", customer: "joe92" });
    u = await uploads();
    expect([u.peach.customer, u.peach.chatUrl, u.peach.chatMissing]).toEqual(["joe92", "https://www.patreon.com/messages/555-1002?mode=campaign&tab=direct-messages", false]);
    // was gespeichert ist, enthält keine Chat-Adressen (die werden bei jeder Anzeige frisch bestimmt)
    const { readFileSync } = await import("node:fs");
    const { listUploads } = await import("@/lib/server/megaUploads");
    for (let i = 0; i < 50 && (await listUploads()).some((x) => x.status === "queued" || x.status === "running"); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 600));
    expect(readFileSync(path.join(data, "mega-uploads.json"), "utf8")).not.toContain("patreon.com");
  });
});
