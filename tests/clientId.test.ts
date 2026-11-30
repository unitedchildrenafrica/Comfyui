import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "cid-"));
beforeAll(() => {
  process.env.DATA_DIR = root;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("ComfyUI-Kennung (clientId)", () => {
  it("bleibt nach einem Neustart der App gleich – sonst gehen Fortschritt und Vorschau laufender Jobs ins Leere", async () => {
    const { persistentClientId } = await import("@/lib/server/clientId");
    const first = persistentClientId();
    expect(first).toMatch(/^[0-9a-f-]{32,36}$/);
    // „Neustart“: neuer Aufruf liest dieselbe Kennung aus DATA_DIR
    expect(persistentClientId()).toBe(first);
    expect(readFileSync(path.join(root, "comfy-client-id"), "utf8").trim()).toBe(first);
  });

  it("kaputte Datei → neue Kennung statt Absturz", async () => {
    const { persistentClientId } = await import("@/lib/server/clientId");
    writeFileSync(path.join(root, "comfy-client-id"), "../kaputt?x=1");
    const id = persistentClientId();
    expect(id).toMatch(/^[0-9a-f-]{32,36}$/);
    expect(persistentClientId()).toBe(id);
  });
});
