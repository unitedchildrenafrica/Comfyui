import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFolder, cleanCustomer } from "@/lib/check";

// Kundenname am Set: Wer die Sets prüft und verschickt, muss sehen, wem ein Set gehört.
const root = mkdtempSync(path.join(tmpdir(), "checkcust-"));
const out = path.join(root, "output");
const data = path.join(root, "data");
const put = (rel: string, content = "x") => {
  mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  writeFileSync(path.join(out, rel), content);
};
let check: typeof import("@/lib/server/check");
const customerOf = async (set: string) => (await check.listSets()).find((s) => s.name === set)?.customer;

beforeAll(async () => {
  process.env.DATA_DIR = data;
  process.env.OUTPUT_DIR = out;
  process.env.MEGA_FAKE_DIR = path.join(root, "mega");
  put("zelda/a.png", "a");
  put("zelda/b.png", "b");
  put("peach/a.png", "p");
  put("anna/a.png", "n");
  check = await import("@/lib/server/check");
});
afterAll(() => {
  delete process.env.MEGA_FAKE_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("Ordner im Check", () => {
  it("mit Kunde = Customs, ohne Kunde = General", () => {
    expect(checkFolder({ customer: "Max Mustermann" })).toBe("customs");
    expect(checkFolder({ customer: "" })).toBe("general");
    expect(checkFolder({ customer: "   " })).toBe("general");
  });
  it("von Hand nach Own gelegt = Own, egal ob mit oder ohne Kunde", () => {
    expect(checkFolder({ customer: "Max Mustermann", own: true })).toBe("own");
    expect(checkFolder({ customer: "", own: true })).toBe("own");
    expect(checkFolder({ customer: "Max Mustermann", own: false })).toBe("customs");
  });
});

describe("cleanCustomer", () => {
  it("räumt auf, lässt Namen aber wie eingegeben", () => {
    expect(cleanCustomer("  Max   Mustermann \n")).toBe("Max Mustermann");
    expect(cleanCustomer("@joe_92 (Discord)")).toBe("@joe_92 (Discord)");
    expect(cleanCustomer("x".repeat(200))).toHaveLength(80);
    expect(cleanCustomer(null)).toBe("");
    expect(cleanCustomer(7)).toBe("");
  });
});

describe("Kundenname am Set", () => {
  it("beim Kopieren nach Check: je Ordner ein Name, ohne Angabe bleibt er leer", async () => {
    await check.copyToCheck({ folders: ["zelda", "peach"], customers: { zelda: " Max  Mustermann " } });
    expect(await customerOf("zelda")).toBe("Max Mustermann");
    expect(await customerOf("peach")).toBe("");
  });

  it("einzelne Dateien in ein benanntes Set", async () => {
    await check.copyToCheck({ files: [{ filename: "a.png", subfolder: "anna" }], name: "anna_custom", customer: "Lisa" });
    expect(await customerOf("anna_custom")).toBe("Lisa");
  });

  it("✓, ✗, Rückgängig und „nochmal prüfen“ lassen den Namen stehen", async () => {
    await check.keepItem("zelda", "a.png");
    await check.dropItem("zelda", "b.png");
    await check.undoItem("zelda", "b.png");
    expect(await customerOf("zelda")).toBe("Max Mustermann");
    expect((await check.listSets()).find((s) => s.name === "zelda")?.kept).toBe(1);
    await check.resetSet("zelda");
    expect(await customerOf("zelda")).toBe("Max Mustermann");
  });

  it("nochmal schicken: ohne Namen bleibt der alte, mit Namen gilt der neue", async () => {
    await check.copyToCheck({ folders: ["zelda"] });
    expect(await customerOf("zelda")).toBe("Max Mustermann");
    await check.copyToCheck({ folders: ["zelda"], customers: { zelda: "Erika" } });
    expect(await customerOf("zelda")).toBe("Erika");
  });

  it("im Check nachtragen, ändern und wieder leeren – die ✓ bleiben", async () => {
    await check.keepItem("peach", "a.png");
    expect(await check.setCustomer("peach", "  Tom ")).toBe("Tom");
    expect(await customerOf("peach")).toBe("Tom");
    expect((await check.listSets()).find((s) => s.name === "peach")?.kept).toBe(1);
    expect(await check.setCustomer("peach", "")).toBe("");
    expect(await customerOf("peach")).toBe("");
    await expect(check.setCustomer("gibtsnicht", "X")).rejects.toThrow(/gibt es nicht/);
    await expect(check.setCustomer("../etc", "X")).rejects.toThrow();
  });

  it("über die API: beim Kopieren mitgeben und danach ändern", async () => {
    const route = await import("@/app/api/check/route");
    const post = async (json: unknown) => {
      const res = await route.POST(new NextRequest("http://x/api/check", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    put("neu/a.png", "neu");
    expect((await post({ action: "copy", folders: ["neu"], customers: { neu: "Kunde A" } })).status).toBe(200);
    expect(await customerOf("neu")).toBe("Kunde A");
    expect((await post({ action: "customer", set: "neu", customer: "Kunde B" })).body).toEqual({ ok: true, customer: "Kunde B" });
    const sets = (await (await route.GET(new NextRequest("http://x/api/check"))).json()) as { sets: { name: string; customer: string }[] };
    expect(sets.sets.find((s) => s.name === "neu")?.customer).toBe("Kunde B");
    expect(JSON.parse(readFileSync(path.join(data, "check", "neu", ".state.json"), "utf8")).customer).toBe("Kunde B");
  });

  it("der Mega-Upload merkt sich, für wen das Set ist", async () => {
    const route = await import("@/app/api/mega/route");
    const uploads = await import("@/lib/server/megaUploads");
    const post = async (json: unknown) => (await (await route.POST(new NextRequest("http://x/api/mega", { method: "POST", body: JSON.stringify(json), headers: { "content-type": "application/json" } }))).json()) as { upload?: { customer?: string } };
    await post({ action: "login", email: "ich@example.com", password: "test" });
    expect((await post({ action: "upload", set: "zelda", name: "Zelda", targetId: "", targetPath: "Cloud" })).upload?.customer).toBe("Erika");
    expect((await post({ action: "upload", set: "peach", name: "Peach", targetId: "", targetPath: "Cloud" })).upload?.customer).toBeUndefined();
    await uploads.idle();
    expect((await uploads.listUploads()).find((u) => u.name === "Zelda")?.customer).toBe("Erika");
  });
});
