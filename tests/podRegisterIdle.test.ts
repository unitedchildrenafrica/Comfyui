import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "podidle-"));
beforeAll(() => {
  Object.assign(process.env, { DATA_DIR: dir, SERVER_MODE: "1", POD_SECRET: "geheim" });
});
afterAll(() => {
  delete process.env.SERVER_MODE;
  delete process.env.POD_SECRET;
  rmSync(dir, { recursive: true, force: true });
});

const register = async (body: unknown) => {
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/pod/register/route");
  return POST(new NextRequest("http://x/api/pod/register", { method: "POST", headers: { "x-pod-secret": "geheim" }, body: JSON.stringify(body) }));
};

describe("Lebenszeichen mit Auto-Löschen", () => {
  it("Server merkt sich den Löschzeitpunkt und zeigt ihn in /api/pod", async () => {
    const at = Date.now() + 2 * 3600_000;
    const res = await register({ url: "https://a.trycloudflare.com", gpu: "RTX 5090", id: "pod1", kind: "bilder", idle: { enabled: true, deadline: at, limitMs: 10_800_000 } });
    expect(res.status).toBe(200);
    const { GET } = await import("@/app/api/pod/route");
    const pods = (await GET().json()).pods;
    expect(pods[0].autoDelete).toEqual({ enabled: true, at, limitMs: 10_800_000 });
  });

  it("alter Pod ohne Wächter (idle fehlt oder null) → keine Anzeige, Anmeldung klappt", async () => {
    expect((await register({ url: "https://a.trycloudflare.com", id: "pod1", kind: "bilder", idle: null })).status).toBe(200);
    expect((await register({ url: "https://a.trycloudflare.com", id: "pod1", kind: "bilder" })).status).toBe(200);
    const { GET } = await import("@/app/api/pod/route");
    expect((await GET().json()).pods[0].autoDelete).toBeNull();
  });
});
