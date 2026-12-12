import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "podurl-"));
beforeAll(() => {
  Object.assign(process.env, { DATA_DIR: dir, SERVER_MODE: "1", POD_SECRET: "geheim" });
});
afterEach(() => vi.useRealTimers());
afterAll(() => {
  delete process.env.SERVER_MODE;
  delete process.env.POD_SECRET;
  rmSync(dir, { recursive: true, force: true });
});

const register = async (body: unknown) => {
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/pod/register/route");
  const res = await POST(new NextRequest("http://x/api/pod/register", { method: "POST", headers: { "x-pod-secret": "geheim" }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const urls = async () => {
  const { getPods } = await import("@/lib/server/podLink");
  return Object.fromEntries(getPods().map((p) => [p.id, p.url]));
};

const GPU1 = "https://gpu.example.com";
const GPU2 = "https://gpu2.example.com";

describe("zwei Pods, feste Tunnel-Adressen", () => {
  it("wer zuerst da ist, behält die Adresse – der zweite bekommt 409 und wird nicht eingetragen", async () => {
    expect((await register({ url: GPU1, id: "podA", kind: "alles" })).status).toBe(200);
    const second = await register({ url: GPU1 + "/", id: "podB", kind: "bilder" });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ ok: false, conflict: true, by: "podA" });
    expect(await urls()).toEqual({ podA: GPU1 });
  });

  it("der zweite Pod meldet sich mit der nächsten Adresse an → beide verbunden", async () => {
    const r = await register({ url: GPU2, id: "podB", kind: "bilder" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(await urls()).toEqual({ podA: GPU1, podB: GPU2 });
  });

  it("Lebenszeichen des Besitzers gehen weiter durch", async () => {
    const r = await register({ url: GPU1, id: "podA", kind: "alles" });
    expect(r.status).toBe(200);
    expect(r.body.changed).toBe(false);
  });

  it("ein Pod darf nicht auf die Adresse des anderen wechseln, solange der lebt", async () => {
    expect((await register({ url: GPU1, id: "podB", kind: "bilder" })).status).toBe(409);
    expect((await urls()).podB).toBe(GPU2);
  });

  it("meldet sich der Besitzer nicht mehr (Pod gelöscht), ist die Adresse nach 90 s wieder frei", async () => {
    const { URL_HOLD_MS } = await import("@/lib/server/podLink");
    vi.useFakeTimers({ now: Date.now() + URL_HOLD_MS + 1000, toFake: ["Date"] });
    const r = await register({ url: GPU1, id: "podC", kind: "alles" });
    expect(r.status).toBe(200);
    expect((await urls()).podC).toBe(GPU1);
  });

  it("kommt der alte Besitzer danach doch zurück, muss er ausweichen", async () => {
    expect((await register({ url: GPU1, id: "podA", kind: "alles" })).status).toBe(409);
  });
});
