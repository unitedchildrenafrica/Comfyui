import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JobRecord } from "@/lib/types";

// Galerie: Server-Modus mit 700 gespiegelten Bildern (3 große Batches) – früher kamen nur die neuesten 500.
const root = mkdtempSync(path.join(tmpdir(), "galerie-"));
const out = path.join(root, "out");
const files: Record<string, unknown> = {};
const t0 = Date.UTC(2026, 10, 20);

function add(subfolder: string, n: number, start: number, kind: "image" | "video" = "image") {
  mkdirSync(path.join(out, subfolder), { recursive: true });
  for (let i = 0; i < n; i++) {
    const filename = `bild_${String(i).padStart(3, "0")}_00001_.${kind === "video" ? "mp4" : "png"}`;
    writeFileSync(path.join(out, subfolder, filename), "x");
    files[`${subfolder}/${filename}`] = { filename, subfolder, type: "output", kind, promptId: `${subfolder}-${i}`, timestamp: start + i * 1000, durationMs: null };
  }
}

beforeAll(() => {
  add("wai/alt", 200, t0); // ältester Batch
  add("krea2/mitte", 300, t0 + 86_400_000);
  add("anima/neu", 190, t0 + 2 * 86_400_000);
  add("video", 10, t0 + 3 * 86_400_000, "video");
  add("ki-influencer/jade/reels/2026-11-24", 4, t0 + 4 * 86_400_000, "video");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "outputs-index.json"), JSON.stringify({ files, prompts: [] }));
  Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out, SERVER_MODE: "1" });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function get(query: string) {
  const { GET } = await import("@/app/api/history/route");
  const res = await GET(new NextRequest(`http://x/api/history?${query}`));
  return (await res.json()) as { items: { subfolder: string; filename: string; kind: string; timestamp: number }[]; next: string | null };
}

describe("Galerie zeigt alle Bilder", () => {
  it("ein alter Ordner liefert alle seine Bilder, auch wenn neuere da sind", async () => {
    const r = await get("folder=wai&limit=300");
    expect(r.items).toHaveLength(200);
    expect(r.items.every((i) => i.subfolder === "wai/alt")).toBe(true);
    expect(r.next).toBeNull();
  });

  it("alle Ordner: seitenweise ohne Lücken und ohne Doppelte, neueste zuerst", async () => {
    const seen = new Set<string>();
    let next: string | null = null;
    let last = Infinity;
    for (let page = 0; page < 10; page++) {
      const r = await get(`limit=300${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      for (const i of r.items) {
        const k = `${i.subfolder}/${i.filename}`;
        expect(seen.has(k)).toBe(false);
        seen.add(k);
        expect(i.timestamp).toBeLessThanOrEqual(last);
        last = i.timestamp;
      }
      next = r.next;
      if (!next) break;
    }
    expect(seen.size).toBe(700);
  });

  it("Filter Bild/Video auf dem Server", async () => {
    const v = await get("kind=video&limit=300");
    expect(v.items).toHaveLength(10);
    const img = await get("kind=image&folder=krea2&limit=500");
    expect(img.items).toHaveLength(300);
  });
});

describe("Alte Animationen aus Wan 2.2", () => {
  it("bleiben in der Galerie, bieten aber keine Einstellungen zum Übernehmen an", async () => {
    const { saveJob } = await import("@/lib/server/store");
    const base = { kind: "video" as const, settings: { prompt: "she waves" }, seed: 5, label: "Winken", createdAt: t0 };
    await saveJob({ ...base, promptId: "video-0", generator: "wan" });
    await saveJob({ ...base, promptId: "video-1", generator: "h3" } as unknown as JobRecord);
    const items = (await get("kind=video&limit=300")).items as unknown as { promptId: string; label: string; hasSettings: boolean }[];
    expect(items.find((i) => i.promptId === "video-0")).toMatchObject({ label: "Winken", hasSettings: false });
    expect(items.find((i) => i.promptId === "video-1")).toMatchObject({ label: "Winken", hasSettings: true });
  });
});

describe("Bereich „KI Influencer“ ist getrennt", () => {
  it("taucht in der Galerie nie auf, auch nicht über den Ordnernamen", async () => {
    expect((await get("limit=1000")).items.some((i) => i.subfolder.startsWith("ki-influencer"))).toBe(false);
    expect((await get("folder=influencer&limit=1000")).items).toHaveLength(0);
  });
  it("mit studio=1 kommen nur dessen Dateien", async () => {
    const r = await get("studio=1&kind=video&limit=1000");
    expect(r.items).toHaveLength(4);
    expect(r.items.every((i) => i.subfolder.startsWith("ki-influencer/jade/reels"))).toBe(true);
  });
});
