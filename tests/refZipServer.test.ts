import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "refzip-"));
const big = Buffer.alloc(3_000_000, 7); // „Originalgröße“: 3 MB bleibt 3 MB

beforeAll(() => {
  Object.assign(process.env, { DATA_DIR: root, SERVER_MODE: "1" });
  mkdirSync(path.join(root, "refs", "sub"), { recursive: true });
  writeFileSync(path.join(root, "refs", "lisa.png"), big);
  writeFileSync(path.join(root, "refs", "sub", "bob.jpg"), "bob");
  writeFileSync(path.join(root, "refs", "alt_vergessen.mp4"), "video");
  writeFileSync(
    path.join(root, "ref-tabs.json"),
    JSON.stringify({ tabs: [[{ kind: "image", filename: "lisa.png" }, { kind: "image", filename: "weg.png" }], [{ kind: "image", filename: "sub/bob.jpg" }]], extra: null, updatedAt: 1 }),
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Refs als ZIP auf dem Server", () => {
  it("alle Refs in Originalgröße, übrige unter „Ohne Tab“, Fehlende gemeldet", async () => {
    const { collectRefZip } = await import("@/lib/server/refZip");
    const { files, missing } = await collectRefZip({ scope: "all" });
    expect(files.map((f) => f.zipPath)).toEqual(["Tab 1/lisa.png", "Tab 2/bob.jpg", "Ohne Tab/alt_vergessen.mp4"]);
    expect(files[0].size).toBe(big.length);
    // weg.png: weder auf dem Server noch auf einem Pod (kein Pod verbunden)
    expect(missing).toEqual(["weg.png"]);
  });

  it("nur ein Tab", async () => {
    const { collectRefZip } = await import("@/lib/server/refZip");
    const { files, missing } = await collectRefZip({ scope: "tab", tab: 2 });
    expect(files.map((f) => f.zipPath)).toEqual(["Tab 2/bob.jpg"]);
    expect(missing).toEqual([]);
  });
});
