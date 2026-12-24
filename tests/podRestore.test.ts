import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchJob, outputBaseName } from "@/lib/podRestore";

// Nachbau des Pods: Gateway mit /_app/… (App auf dem Pod) und ComfyUI (/history, /view)
const root = mkdtempSync(path.join(tmpdir(), "podrestore-"));
const out = path.join(root, "out");
const pod = {
  old: false,
  files: {} as Record<string, Buffer>,
  history: {} as Record<string, unknown>,
  secrets: [] as (string | undefined)[],
  views: [] as string[],
};
let server: Server;
let url = "";

const png = (text: string) => Buffer.from(`PNG-${text}`);

beforeAll(async () => {
  Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out, SERVER_MODE: "1", POD_SECRET: "geheim" });
  mkdirSync(out, { recursive: true });
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    pod.secrets.push(req.headers["x-pod-secret"] as string | undefined);
    const json = (data: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (u.pathname === "/_app/api/outputs") {
      if (pod.old) {
        res.writeHead(404, { "content-type": "text/html" });
        return res.end("<html>404</html>");
      }
      const folder = u.searchParams.get("folder") ?? "";
      const files = Object.entries(pod.files)
        .filter(([k]) => k.startsWith(`${folder}/`))
        .map(([k, buf]) => ({ subfolder: path.dirname(k), filename: path.basename(k), size: buf.length, mtime: 1_700_000_000_000 }));
      return json({ files });
    }
    if (u.pathname === "/_app/api/zip") {
      const stats: Record<string, { files: number; bytes: number }> = {};
      for (const [k, buf] of Object.entries(pod.files)) {
        const parts = k.split("/").slice(0, -1);
        for (let i = 1; i <= parts.length; i++) {
          const s = (stats[parts.slice(0, i).join("/")] ??= { files: 0, bytes: 0 });
          s.files++;
          s.bytes += buf.length;
        }
      }
      return json({ folders: Object.keys(stats), stats });
    }
    if (u.pathname === "/history") return json(pod.history);
    if (u.pathname === "/view") {
      const k = `${u.searchParams.get("subfolder")}/${u.searchParams.get("filename")}`;
      pod.views.push(k);
      const buf = pod.files[k];
      if (!buf) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(buf);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { registerPod } = await import("@/lib/server/podLink");
  await registerPod({ id: "podA", url, kind: "alles", gpu: "RTX 5090" });
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  delete process.env.SERVER_MODE;
  delete process.env.POD_SECRET;
  rmSync(root, { recursive: true, force: true });
});

/** Zurückholen starten und warten, bis es fertig ist */
async function restore(folder: string) {
  const { startRestore, restoreJob } = await import("@/lib/server/podRestore");
  await startRestore("podA", folder);
  for (let i = 0; i < 400 && restoreJob()?.running; i++) await new Promise((r) => setTimeout(r, 25));
  return restoreJob()!;
}
const indexed = async () => (await (await import("@/lib/server/mirror")).listMirrored()).map((m) => `${m.subfolder}/${m.filename}`).sort();

describe("Dateinamen und Jobs", () => {
  it("Name, den der Job vergeben hat", () => {
    expect(outputBaseName("bild_001_00001_.png")).toBe("bild_001");
    expect(outputBaseName("clip_00003.mp4")).toBe("clip");
    expect(outputBaseName("Sedusa_Strand_12_00002_.png")).toBe("Sedusa_Strand_12");
    expect(outputBaseName("foto.png")).toBe("foto");
  });

  it("gleicher Ordner und Name; bei mehreren der letzte vor der Datei", () => {
    const jobs = new Map([
      ["bild", [
        { promptId: "a", folder: "wai", label: "bild", createdAt: 1000 },
        { promptId: "b", folder: "wai", label: "bild", createdAt: 500_000 },
        { promptId: "c", folder: "pony", label: "bild", createdAt: 400_000 },
      ]],
    ]);
    expect(matchJob({ subfolder: "wai", filename: "bild_00001_.png", mtime: 300_000 }, jobs)?.promptId).toBe("a");
    expect(matchJob({ subfolder: "wai", filename: "bild_00002_.png", mtime: 600_000 }, jobs)?.promptId).toBe("b");
    expect(matchJob({ subfolder: "pony/2026", filename: "bild_00001_.png", mtime: 600_000 }, jobs)?.promptId).toBe("c");
    expect(matchJob({ subfolder: "anima", filename: "bild_00001_.png", mtime: 600_000 }, jobs)).toBeNull();
    expect(matchJob({ subfolder: "wai", filename: "anders_00001_.png", mtime: 600_000 }, jobs)).toBeNull();
  });
});

describe("Ordner vom Pod zurückholen", () => {
  it("in der Galerie gelöschter Ordner kommt zurück – ohne ComfyUI-Verlauf, mit dem Job vom Server", async () => {
    const { forgetMirroredMany, deletedMap } = await import("@/lib/server/mirror");
    pod.files = { "Sedusa/bild_001_00001_.png": png("eins"), "Sedusa/bild_002_00001_.png": png("zwei!"), "Sedusa/sub/clip_00001.mp4": png("video") };
    // Job-Einstellungen liegen auf dem Server (DATA_DIR/jobs), auch wenn die Bilder gelöscht sind
    mkdirSync(path.join(root, "jobs"), { recursive: true });
    writeFileSync(
      path.join(root, "jobs", "job-eins.json"),
      JSON.stringify({ promptId: "job-eins", kind: "image", generator: "wai", settings: { generator: "wai", folder: "Sedusa", batchSize: 1 }, seed: 1, label: "bild_001", createdAt: 1_699_999_000_000 }),
    );
    // so sieht es nach dem Löschen des Ordners aus: keine Dateien, dafür Vermerke
    await forgetMirroredMany(Object.keys(pod.files).map((k) => ({ subfolder: path.dirname(k), filename: path.basename(k) })));
    expect(Object.keys(await deletedMap())).toHaveLength(3);

    const { podFolders } = await import("@/lib/server/podRestore");
    const before = await podFolders();
    expect(before[0]).toMatchObject({ id: "podA", gpu: "RTX 5090" });
    expect(before[0].folders.find((f) => f.folder === "Sedusa")).toEqual({ folder: "Sedusa", files: 3, bytes: 8 + 9 + 9, here: 0 });

    const job = await restore("Sedusa");
    expect(job).toMatchObject({ running: false, total: 3, fetched: 3, present: 0, failedCount: 0 });
    expect(job.error).toBeUndefined();
    expect(readFileSync(path.join(out, "Sedusa", "bild_002_00001_.png")).toString()).toBe("PNG-zwei!");
    expect(readFileSync(path.join(out, "Sedusa", "sub", "clip_00001.mp4")).toString()).toBe("PNG-video");
    // wieder in der Galerie, Vermerke weg
    expect(await indexed()).toEqual(["Sedusa/bild_001_00001_.png", "Sedusa/bild_002_00001_.png", "Sedusa/sub/clip_00001.mp4"]);
    expect(await deletedMap()).toEqual({});
    const { listMirrored } = await import("@/lib/server/mirror");
    const byName = Object.fromEntries((await listMirrored()).map((m) => [m.filename, m]));
    expect(byName["bild_001_00001_.png"]).toMatchObject({ promptId: "job-eins", kind: "image", timestamp: 1_700_000_000_000 });
    expect(byName["bild_002_00001_.png"].promptId).toMatch(/^pod-[0-9a-f]{16}$/);
    expect(byName["clip_00001.mp4"].kind).toBe("video");
    // jede Anfrage an den Pod trägt das Pod-Geheimnis
    expect(pod.secrets.every((s) => s === "geheim")).toBe(true);
    expect((await podFolders())[0].folders.find((f) => f.folder === "Sedusa")?.here).toBe(3);
  });

  it("nochmal starten holt nichts doppelt", async () => {
    pod.views = [];
    const job = await restore("Sedusa");
    expect(job).toMatchObject({ total: 3, fetched: 0, present: 3, failedCount: 0 });
    expect(pod.views).toEqual([]);
  });

  it("steht die Datei noch im ComfyUI-Verlauf, gilt dessen Job (sonst holte der Spiegel sie ein zweites Mal)", async () => {
    pod.files = { "Terra/bild_001_00001_.png": png("terra") };
    pod.history = {
      "verlauf-1": {
        outputs: { "15": { images: [{ filename: "bild_001_00001_.png", subfolder: "Terra", type: "output" }] } },
        status: { status_str: "success", completed: true, messages: [["execution_start", { timestamp: 1_701_000_000_000 }], ["execution_success", { timestamp: 1_701_000_020_000 }]] },
      },
    };
    const job = await restore("Terra");
    expect(job).toMatchObject({ fetched: 1, failedCount: 0 });
    const { listMirrored, mirrorEntry } = await import("@/lib/server/mirror");
    const m = (await listMirrored()).find((x) => x.subfolder === "Terra")!;
    expect(m).toMatchObject({ promptId: "verlauf-1", timestamp: 1_701_000_000_000, durationMs: 20_000 });
    // der Spiegel findet danach nichts Neues
    pod.views = [];
    const { podHistory } = await import("@/lib/server/history");
    const { withPod } = await import("@/lib/server/podLink");
    for (const e of await withPod("podA", () => podHistory(100))) await mirrorEntry({ ...e, podId: "podA" });
    expect(pod.views).toEqual([]);
    expect((await indexed()).filter((k) => k.startsWith("Terra/"))).toEqual(["Terra/bild_001_00001_.png"]);
    pod.history = {};
  });

  it("gleicher Name, andere Datei auf dem Server: nichts wird überschrieben", async () => {
    pod.files = { "Mix/bild_001_00001_.png": png("vom-pod") };
    mkdirSync(path.join(out, "Mix"), { recursive: true });
    writeFileSync(path.join(out, "Mix", "bild_001_00001_.png"), "andere Datei, anderer Pod");
    const job = await restore("Mix");
    expect(job).toMatchObject({ fetched: 1, failedCount: 0 });
    expect(readFileSync(path.join(out, "Mix", "bild_001_00001_.png")).toString()).toBe("andere Datei, anderer Pod");
    const { listMirrored } = await import("@/lib/server/mirror");
    const m = (await listMirrored()).find((x) => x.subfolder === "Mix")!;
    expect(m.podFilename).toBe("bild_001_00001_.png");
    expect(m.filename).not.toBe("bild_001_00001_.png");
    expect(readFileSync(path.join(out, "Mix", m.filename)).toString()).toBe("PNG-vom-pod");
    // und beim nächsten Mal wird die umbenannte Kopie erkannt
    expect(await restore("Mix")).toMatchObject({ fetched: 0, present: 1 });
  });

  it("Datei fehlt auf dem Pod inzwischen: zählt als fehlgeschlagen, der Rest kommt trotzdem", async () => {
    pod.files = { "Weg2/a_00001_.png": png("a"), "Weg2/b_00001_.png": png("b") };
    const list = pod.files;
    const { fetchPodFiles } = await import("@/lib/server/mirror");
    const { withPod } = await import("@/lib/server/podLink");
    pod.files = { "Weg2/a_00001_.png": list["Weg2/a_00001_.png"] };
    const results: string[] = [];
    await withPod("podA", () =>
      fetchPodFiles(
        Object.entries(list).map(([k, buf]) => ({ subfolder: "Weg2", filename: path.basename(k), kind: "image" as const, size: buf.length, promptId: "x", timestamp: 1, durationMs: null })),
        (r, f, err) => results.push(`${f.filename}: ${r}${err ? ` (${err})` : ""}`),
      ),
    );
    expect(results.sort()).toEqual(["a_00001_.png: fetched", "b_00001_.png: failed (HTTP 404)"]);
    expect(existsSync(path.join(out, "Weg2", "b_00001_.png"))).toBe(false);
  });

  it("alte App auf dem Pod: klare Meldung mit dem Befehl zum Aktualisieren", async () => {
    pod.old = true;
    const { startRestore, restoreJob } = await import("@/lib/server/podRestore");
    await expect(startRestore("podA", "Sedusa")).rejects.toThrow(/bash \/workspace\/start-frontend\.sh/);
    expect(restoreJob()).toMatchObject({ running: false });
    pod.old = false;
  });

  it("leerer Ordner und unbekannter Pod werden abgelehnt", async () => {
    const { startRestore } = await import("@/lib/server/podRestore");
    pod.files = {};
    await expect(startRestore("podA", "Nichts")).rejects.toThrow(/liegt in „Nichts“ nichts/);
    await expect(startRestore("gibtsnicht", "Sedusa")).rejects.toThrow(/nicht verbunden/);
  });
});

describe("Dateiliste der App auf dem Pod", () => {
  it("GET /api/outputs?folder=… nennt Bilder und Videos samt Unterordnern, kein Audio, keinen Ausbruch", async () => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/outputs/route");
    mkdirSync(path.join(out, "Liste", "tag"), { recursive: true });
    writeFileSync(path.join(out, "Liste", "a_00001_.png"), "12345");
    writeFileSync(path.join(out, "Liste", "tag", "clip_00001.mp4"), "1234567");
    writeFileSync(path.join(out, "Liste", "ton.wav"), "x");
    writeFileSync(path.join(out, "Liste", "notiz.txt"), "x");
    const res = await GET(new NextRequest("http://x/api/outputs?folder=Liste"));
    const { files } = (await res.json()) as { files: { subfolder: string; filename: string; size: number; mtime: number }[] };
    expect(files.map((f) => [f.subfolder, f.filename, f.size])).toEqual([
      ["Liste", "a_00001_.png", 5],
      ["Liste/tag", "clip_00001.mp4", 7],
    ]);
    expect(files.every((f) => f.mtime > 1_600_000_000_000)).toBe(true);
    expect((await GET(new NextRequest("http://x/api/outputs?folder=../etc"))).status).toBe(400);
    expect((await GET(new NextRequest("http://x/api/outputs"))).status).toBe(400);
  });
});
