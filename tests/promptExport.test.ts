import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseBatch } from "@/lib/batch";
import { exportPrompts } from "@/lib/promptExport";
import type { JobRecord } from "@/lib/types";

// Galerie: alle Prompts eines Ordners als Text zum Kopieren (Batch-Format)
const img = (promptId: string, positive: string, name: string, extra: Partial<JobRecord> = {}): JobRecord =>
  ({ promptId, kind: "image", generator: "wai", settings: { generator: "wai", folder: "zoe", positive: "", negative: "" }, prompt: { positive, negative: "lowres, bad anatomy", name }, seed: 1, label: name, createdAt: 1000, ...extra }) as unknown as JobRecord;

describe("Prompts als Text", () => {
  it("ein Block je Prompt im Batch-Format – lässt sich so wieder als Batch einfügen", () => {
    const r = exportPrompts([img("a", "1girl, zoe, silver hair", "bild_001"), img("b", "1girl, zoe, beach,\nsunset", "bild_002")]);
    expect(r.text).toBe("positive: 1girl, zoe, silver hair\nnegative: lowres, bad anatomy\nname: bild_001\n---\npositive: 1girl, zoe, beach,\nsunset\nnegative: lowres, bad anatomy\nname: bild_002");
    expect(r).toMatchObject({ count: 2, duplicates: 0, missing: 0 });
    const back = parseBatch(r.text, "");
    expect(back.errors).toEqual([]);
    expect(back.items.map((i) => [i.positive, i.name])).toEqual([
      ["1girl, zoe, silver hair", "bild_001"],
      ["1girl, zoe, beach,\nsunset", "bild_002"],
    ]);
  });

  it("derselbe Prompt nur einmal; Bilder ohne gespeicherte Einstellungen werden gezählt", () => {
    const r = exportPrompts([img("a", "eins", "bild_001"), img("a2", "eins", "bild_001"), null, img("b", "zwei", "bild_002"), undefined]);
    expect(r).toMatchObject({ count: 2, duplicates: 1, missing: 2 });
    expect(r.text.split("\n---\n")).toHaveLength(2);
  });

  it("Einzelprompt ohne Batch (Prompt steht in den Einstellungen), ohne Negativ", () => {
    const single = { promptId: "s", kind: "image", generator: "anima", settings: { generator: "anima", positive: " solo, portrait ", negative: "" }, seed: 1, label: "bild_001", createdAt: 1 } as unknown as JobRecord;
    expect(exportPrompts([single]).text).toBe("positive: solo, portrait\nname: bild_001");
  });

  it("Videos: Name und kompletter Prompt", () => {
    const h3 = { promptId: "v", kind: "video", generator: "h3", settings: { mode: "FL2VA", promptInput: "full", fullPrompt: "summary:\nZoe walks", blocks: {} }, seed: 1, label: "Clip 3", createdAt: 1 } as unknown as JobRecord;
    const wan = { promptId: "w", kind: "video", generator: "wan", settings: { prompt: "she waves" }, seed: 1, label: "Winken", createdAt: 1 } as unknown as JobRecord;
    expect(exportPrompts([h3, wan]).text).toBe("name: Clip 3\nsummary:\nZoe walks\n---\nname: Winken\nshe waves");
  });
});

describe("Galerie → Prompts eines Ordners", () => {
  const root = mkdtempSync(path.join(tmpdir(), "prompts-"));
  const out = path.join(root, "out");
  const files: Record<string, unknown> = {};
  const t0 = Date.UTC(2026, 10, 20);
  const env = { ...process.env };
  let get: (query: string) => Promise<Response>;

  beforeAll(async () => {
    Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out, SERVER_MODE: "1" });
    const { saveJob, saveBatch } = await import("@/lib/server/store");
    const put = (subfolder: string, filename: string, promptId: string, timestamp: number) => {
      mkdirSync(path.join(out, subfolder), { recursive: true });
      writeFileSync(path.join(out, subfolder, filename), "x");
      files[`${subfolder}/${filename}`] = { filename, subfolder, type: "output", kind: "image", promptId, timestamp, durationMs: null };
    };
    // Set „zoe“: ein Batch mit 5 Blöcken, je 2 Bilder (Anzahl Bilder = 2), in durcheinander fertig gewordener Reihenfolge
    const promptIds = [1, 2, 3, 4, 5].map((n) => `zoe-${n}`);
    for (const [i, id] of promptIds.entries()) {
      await saveJob(img(id, `1girl, zoe, pose ${i + 1}`, `bild_00${i + 1}`, { batchId: "batch-zoe", index: i }));
      for (const copy of [1, 2]) put("zoe", `bild_00${i + 1}_0000${copy}_.png`, id, t0 + ((i * 7) % 5) * 1000 + copy);
    }
    await saveBatch({ id: "batch-zoe", promptIds, createdAt: t0 } as never);
    // später: Block 2 nochmal generiert (derselbe Prompt), ein Bild ohne gespeicherten Job, ein anderer Ordner
    await saveJob(img("zoe-2b", "1girl, zoe, pose 2", "bild_002"));
    put("zoe", "bild_002_00003_.png", "zoe-2b", t0 + 86_400_000);
    put("zoe", "fremd.png", "unbekannt", t0 + 86_400_000 + 5000);
    await saveJob(img("anna-1", "1girl, anna", "bild_001"));
    put("anna", "bild_001_00001_.png", "anna-1", t0 + 2 * 86_400_000);
    writeFileSync(path.join(root, "outputs-index.json"), JSON.stringify({ files, prompts: [] }));
    const { GET } = await import("@/app/api/history/route");
    get = (query) => GET(new NextRequest(`http://x/api/history?${query}`));
  });
  afterAll(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });

  it("alle Prompts des Ordners, in der Reihenfolge des Batches (erster Block zuerst), jeder einmal", async () => {
    const r = (await (await get("folder=zoe&prompts=1&nohd=1")).json()) as { text: string; count: number; files: number; duplicates: number; missing: number };
    expect(r).toMatchObject({ count: 5, files: 12, missing: 1 });
    expect(parseBatch(r.text, "").items.map((i) => i.positive)).toEqual([1, 2, 3, 4, 5].map((n) => `1girl, zoe, pose ${n}`));
    expect(r.text).not.toContain("anna");
  });

  it("nur ein Tag; als Textdatei zum Herunterladen", async () => {
    const day = (await (await get("folder=zoe&prompts=1&day=2026-11-21&tz=UTC")).json()) as { text: string; count: number; files: number };
    expect(day).toMatchObject({ count: 1, files: 2 });
    const res = await get("folder=zoe&prompts=1&download=1");
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="prompts_zoe\.txt"/);
    expect((await res.text()).split("\n---\n")).toHaveLength(5);
  });

  it("die normale Galerie-Liste bleibt, wie sie war", async () => {
    const r = (await (await get("folder=zoe&limit=5")).json()) as { items: unknown[]; next: string | null; text?: string };
    expect(r.items).toHaveLength(5);
    expect(r.next).toBeTruthy();
    expect(r.text).toBeUndefined();
  });
});
