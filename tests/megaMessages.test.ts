import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEGA_MESSAGES_DEFAULT, megaMessage, normalizeMegaMessages } from "@/lib/mega";

// Nachricht für den Kunden: drei Texte zur Auswahl, kopiert wird „Text, Leerzeile, Link“.
const LINK = "https://mega.nz/folder/AbCdEf#schluessel";

describe("megaMessage", () => {
  it("Text, eine Leerzeile, dann der Link", () => {
    expect(megaMessage(MEGA_MESSAGES_DEFAULT[0], LINK)).toBe(`Hiii, your set is ready :)\nEnjoy!\nAs always: if anything's missing or something's not right, just message me 🫶\n\n${LINK}`);
  });
  it("Leerzeilen am Rand des Textes verdoppeln die Leerzeile nicht; leerer Text → nur der Link", () => {
    expect(megaMessage("\n Hi :)\n\n\n", LINK)).toBe(`Hi :)\n\n${LINK}`);
    expect(megaMessage("  \n", LINK)).toBe(LINK);
  });
});

describe("normalizeMegaMessages", () => {
  it("immer genau drei Texte; Fehlendes, Leeres und Unsinn werden zum Vorschlag", () => {
    expect(MEGA_MESSAGES_DEFAULT).toHaveLength(3);
    expect(normalizeMegaMessages(null)).toEqual(MEGA_MESSAGES_DEFAULT);
    expect(normalizeMegaMessages(["Eins", "   ", 7, "zu viel"])).toEqual(["Eins", MEGA_MESSAGES_DEFAULT[1], MEGA_MESSAGES_DEFAULT[2]]);
  });
  it("Zeilenumbrüche bleiben, Windows-Umbrüche werden vereinheitlicht, Länge ist begrenzt", () => {
    const [a, b] = normalizeMegaMessages(["Hi\r\nda\n", "x".repeat(5000), ""]);
    expect(a).toBe("Hi\nda");
    expect(b).toHaveLength(1000);
  });
});

describe("/api/mega – Nachrichten", () => {
  const root = mkdtempSync(path.join(tmpdir(), "megamsg-"));
  let route: typeof import("@/app/api/mega/route");
  const get = async () => (await (await route.GET(new NextRequest("http://x/api/mega?messages=1"))).json()) as { messages: string[] };
  const post = async (json: unknown) => {
    const res = await route.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }));
    return { status: res.status, body: (await res.json()) as { messages: string[] } };
  };
  beforeAll(async () => {
    process.env.DATA_DIR = path.join(root, "data");
    process.env.MEGA_FAKE_DIR = path.join(root, "mega");
    route = await import("@/app/api/mega/route");
  });
  afterAll(() => {
    delete process.env.MEGA_FAKE_DIR;
    rmSync(root, { recursive: true, force: true });
  });

  it("ohne Gespeichertes kommen die drei Vorschläge", async () => {
    expect((await get()).messages).toEqual(MEGA_MESSAGES_DEFAULT);
  });
  it("Ändern speichert im Datenordner und bleibt; ein geleerter Text wird wieder zum Vorschlag", async () => {
    const r = await post({ action: "messages", messages: ["Hey, fertig!\nViel Spaß", MEGA_MESSAGES_DEFAULT[1], ""] });
    expect(r.status).toBe(200);
    expect(r.body.messages).toEqual(["Hey, fertig!\nViel Spaß", MEGA_MESSAGES_DEFAULT[1], MEGA_MESSAGES_DEFAULT[2]]);
    expect((await get()).messages[0]).toBe("Hey, fertig!\nViel Spaß");
    expect(JSON.parse(readFileSync(path.join(root, "data", "mega-messages.json"), "utf8"))).toEqual(r.body.messages);
  });
  it("kein Array → abgelehnt, nichts geändert", async () => {
    expect((await post({ action: "messages", messages: "kaputt" })).status).toBe(400);
    expect((await get()).messages[0]).toBe("Hey, fertig!\nViel Spaß");
  });
});
