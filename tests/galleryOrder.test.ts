import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { afterCursor, galleryCursor, orderGallery } from "@/lib/galleryOrder";

type Row = { key: string; timestamp: number; batch?: { id: string; pos: number } };
const order = (rows: Row[]) => orderGallery([...rows], (r) => r.key, (r) => r.batch).map((r) => r.key);

describe("Reihenfolge der Galerie", () => {
  it("ohne Batch: neueste zuerst, Gleichstand nach Pfad", () => {
    expect(order([{ key: "b", timestamp: 5 }, { key: "c", timestamp: 9 }, { key: "a", timestamp: 5 }])).toEqual(["c", "a", "b"]);
  });

  it("Batch von zwei Pods: nach Block-Reihenfolge statt nach Zeit", () => {
    // Pod A macht die Blöcke 0, 2, 4 schnell, Pod B die Blöcke 1, 3, 5 langsam
    const b = (pos: number, timestamp: number): Row => ({ key: `set_${pos}`, timestamp, batch: { id: "x", pos } });
    const rows = [b(0, 100), b(2, 110), b(4, 120), b(1, 150), b(3, 200), b(5, 250)];
    expect(order(rows)).toEqual(["set_5", "set_4", "set_3", "set_2", "set_1", "set_0"]);
  });

  it("der Batch steht als Block dort, wo sein jüngstes Bild steht", () => {
    const rows: Row[] = [
      { key: "davor", timestamp: 50 },
      { key: "x0", timestamp: 100, batch: { id: "x", pos: 0 } },
      { key: "zwischendrin", timestamp: 150 },
      { key: "x1", timestamp: 200, batch: { id: "x", pos: 1 } },
      { key: "danach", timestamp: 300 },
    ];
    expect(order(rows)).toEqual(["danach", "x1", "x0", "zwischendrin", "davor"]);
  });

  it("zwei gleichzeitig laufende Batches mischen sich nicht, mehrere Bilder je Job bleiben zusammen", () => {
    const rows: Row[] = [
      { key: "a0_2", timestamp: 100, batch: { id: "a", pos: 0 } },
      { key: "a0_1", timestamp: 100, batch: { id: "a", pos: 0 } },
      { key: "v0", timestamp: 120, batch: { id: "v", pos: 0 } },
      { key: "a1_1", timestamp: 140, batch: { id: "a", pos: 1 } },
      { key: "v1", timestamp: 160, batch: { id: "v", pos: 1 } },
    ];
    expect(order(rows)).toEqual(["v1", "v0", "a1_1", "a0_1", "a0_2"]);
  });

  it("Cursor: weiter nach der letzten Zeile, auch wenn sie nicht nach Zeit sortiert ist", () => {
    const b = (pos: number, timestamp: number): Row => ({ key: `set_${pos}`, timestamp, batch: { id: "x", pos } });
    const rows = orderGallery([b(0, 100), b(2, 110), b(1, 150), b(3, 200), { key: "alt", timestamp: 10 }], (r) => r.key, (r) => r.batch);
    const page1 = rows.slice(0, 2);
    const rest = afterCursor(rows, galleryCursor(page1[1].timestamp, page1[1].key), (r) => r.key);
    expect(rest.map((r) => r.key)).toEqual(["set_1", "set_0", "alt"]);
    // Zeile inzwischen gelöscht → nach der Zeit weiter
    expect(afterCursor(rows, galleryCursor(100, "weg"), (r) => r.key).map((r) => r.key)).toEqual(["alt"]);
  });
});

// Über die Route: ein Batch, den zwei Pods durcheinander fertig gemacht haben
describe("Galerie-Liste hält einen Batch in Block-Reihenfolge", () => {
  const root = mkdtempSync(path.join(tmpdir(), "galerie-batch-"));
  const out = path.join(root, "out");
  const env = { ...process.env };
  const files: Record<string, unknown> = {};
  const put = (filename: string, promptId: string, timestamp: number) => {
    mkdirSync(path.join(out, "set"), { recursive: true });
    writeFileSync(path.join(out, "set", filename), "x");
    files[`set/${filename}`] = { filename, subfolder: "set", type: "output", kind: "image", promptId, timestamp, durationMs: null };
  };

  beforeAll(() => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    // Pod A (gerade Blöcke) braucht 10 s je Bild, Pod B (ungerade) 25 s
    ids.forEach((id, i) => put(`bild_${String(i + 1).padStart(3, "0")}_00001_.png`, id, 1_000_000 + (i % 2 ? 25_000 : 10_000) * (Math.floor(i / 2) + 1)));
    put("einzeln_00001_.png", "solo", 900_000);
    mkdirSync(path.join(root, "batches"), { recursive: true });
    writeFileSync(path.join(root, "batches", "b1.json"), JSON.stringify({ id: "b1", generator: "wai", promptIds: ids, total: 12, createdAt: 1_000_000 }));
    writeFileSync(path.join(root, "outputs-index.json"), JSON.stringify({ files, prompts: [] }));
    Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out, SERVER_MODE: "1" });
  });
  afterAll(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });

  const get = async (query: string) => {
    const { GET } = await import("@/app/api/history/route");
    return (await (await GET(new NextRequest(`http://x/api/history?${query}`))).json()) as { items: { filename: string }[]; next: string | null };
  };

  it("letzter Block oben, erster unten – seitenweise ohne Lücken und Doppelte", async () => {
    const names: string[] = [];
    let next: string | null = null;
    for (let page = 0; page < 10; page++) {
      const r = await get(`limit=5${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      names.push(...r.items.map((i) => i.filename));
      next = r.next;
      if (!next) break;
    }
    expect(names).toEqual([...Array.from({ length: 12 }, (_, i) => `bild_${String(12 - i).padStart(3, "0")}_00001_.png`), "einzeln_00001_.png"]);
  });
});
