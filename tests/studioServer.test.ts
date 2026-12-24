import { type Server, createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILTIN_FIGURES, STUDIO_FOLDER } from "@/lib/studio";

// Bereich „KI Influencer“: Speicher, Jobs gegen ein nachgebautes ComfyUI, strikte Trennung von der Galerie
const root = mkdtempSync(path.join(tmpdir(), "studio-"));
const out = path.join(root, "out");
const LORAS = ["krea2_jade_mori.safetensors", "sub/look_candid.safetensors", "inline-skin-lora-krea-2-raw.safetensors", "MiniMaxH3/h3_realism_people.safetensors", "MiniMaxH3/h3_realism_slider.safetensors"];
const combo = (list: string[]) => [list];
const NODES: Record<string, unknown> = {
  CheckpointLoaderSimple: { ckpt_name: combo(["a.safetensors"]) },
  LoraLoader: { lora_name: combo(LORAS) },
  LoraLoaderModelOnly: { lora_name: combo(LORAS) },
  VAELoader: { vae_name: combo(["qwen_image_vae.safetensors"]) },
  UpscaleModelLoader: { model_name: combo([]) },
  UNETLoader: { unet_name: combo(["lustify-v10-krea-turbo-fp8.safetensors", "Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors", "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors"]) },
  CLIPLoader: { clip_name: combo(["qwen3vl_4b_fp8_scaled.safetensors", "qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors"]), type: combo(["krea2"]) },
};
const prompts: Record<string, { class_type: string; inputs: Record<string, unknown> }>[] = [];
const uploads: string[] = [];
let comfy: Server;

const put = (rel: string) => {
  mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
  writeFileSync(path.join(out, rel), "x");
};
const START = `${STUDIO_FOLDER}/jade/startbilder`;

beforeAll(async () => {
  comfy = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const json = (data: unknown) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(data)));
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      if (url.pathname.startsWith("/object_info/")) {
        const cls = url.pathname.split("/").pop()!;
        return json(NODES[cls] ? { [cls]: { input: { required: NODES[cls] } } } : {});
      }
      if (url.pathname === "/prompt") {
        prompts.push(JSON.parse(body).prompt);
        return json({ prompt_id: `job-${prompts.length}` });
      }
      if (url.pathname === "/upload/image") {
        uploads.push(/filename="([^"]+)"/.exec(body)![1]);
        return json({ name: "ok" });
      }
      if (url.pathname === "/view") return res.writeHead(uploads.includes(url.searchParams.get("filename")!) ? 200 : 404).end();
      return json({});
    });
  });
  await new Promise<void>((r) => comfy.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { DATA_DIR: root, OUTPUT_DIR: out, COMFY_URL: `http://127.0.0.1:${(comfy.address() as AddressInfo).port}` });
  delete process.env.SERVER_MODE;
  put(`${START}/bild_00001_.png`);
  put(`${STUDIO_FOLDER}/jade/reels/2026-12-24/milk_00001.mp4`);
  put("wai/a.png");
  put("video/2026-12-24/b.mp4");
});
afterAll(() => {
  comfy.close();
  rmSync(root, { recursive: true, force: true });
});

async function post(json: unknown) {
  const { POST } = await import("@/app/api/studio/route");
  const res = await POST(new NextRequest("http://x/api/studio", { method: "POST", body: JSON.stringify(json) }));
  return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
const DRAFT = { figureId: "jade", title: "Milk run", place: "at a small petrol station shop at night", outfit: "an oversized black hoodie", line: "I went out for milk. That was two hours ago." };

describe("Figuren", () => {
  it("liefert Jade, Raven und Blair mit, Änderungen bleiben, Zurücksetzen stellt sie wieder her", async () => {
    const { getFigures } = await import("@/lib/server/studio");
    expect((await getFigures()).map((f) => f.id)).toEqual(["jade", "raven", "blair"]);
    const jade = { ...BUILTIN_FIGURES[0], voiceId: "abc123" };
    expect((await post({ action: "figure", figure: jade })).body.figure.voiceId).toBe("abc123");
    expect((await getFigures())[0].voiceId).toBe("abc123");
    await post({ action: "figure-reset", id: "jade" });
    expect((await getFigures())[0].voiceId).toBe("");
  });

  it("neue Figur: doppelte Namen und nicht erwachsenes Aussehen werden abgelehnt", async () => {
    const f = { name: "Nova Lane", trigger: "n0va", look: "British woman, short red hair", age: 29, loras: [] };
    expect((await post({ action: "figure", figure: { ...f, look: "teenage girl" }, isNew: true })).status).toBe(400);
    expect((await post({ action: "figure", figure: f, isNew: true })).body.figure.id).toBe("nova_lane");
    expect((await post({ action: "figure", figure: f, isNew: true })).status).toBe(400);
    await post({ action: "figure-reset", id: "nova_lane" });
  });

  it("eine kaputte Datei wird nicht still überschrieben", async () => {
    const file = path.join(root, "studio", "figures.json");
    const before = readFileSync(file, "utf8");
    writeFileSync(file, "{kaputt");
    expect((await post({ action: "figure", figure: BUILTIN_FIGURES[1] })).status).toBe(500);
    expect(readFileSync(file, "utf8")).toBe("{kaputt");
    writeFileSync(file, before);
  });
});

describe("Reel: Startbild → Auswahl → Video", () => {
  it("läuft über die normale Queue, mit den LoRA-Namen des Pods und eigenem Ordner", async () => {
    const { reel } = (await post({ action: "reel", draft: DRAFT })).body;
    const img = await post({ action: "images", id: reel.id, count: 3 });
    expect(img.status).toBe(200);
    const wf = prompts.at(-1)!;
    const save = Object.values(wf).find((n) => n.class_type === "SaveImage")!;
    expect(save.inputs.filename_prefix).toBe(`${START}/bild`);
    expect(Object.values(wf).filter((n) => n.class_type === "LoraLoaderModelOnly").map((n) => n.inputs.lora_name)).toEqual(["krea2_jade_mori.safetensors", "sub/look_candid.safetensors", "inline-skin-lora-krea-2-raw.safetensors"]);
    expect(img.body.reel.imageJobs).toEqual(img.body.result.promptIds);

    expect((await post({ action: "video", id: reel.id })).body.error).toMatch(/Startbild/);
    // nur Startbilder der eigenen Figur
    expect((await post({ action: "start", id: reel.id, file: { subfolder: "wai", filename: "a.png" } })).status).toBe(400);
    expect((await post({ action: "start", id: reel.id, file: { subfolder: START, filename: "bild_00001_.png" } })).status).toBe(200);

    const vid = await post({ action: "video", id: reel.id });
    expect(vid.body.error).toBeUndefined();
    expect(uploads).toEqual([`studio_${reel.id}_bild_00001_.png`]);
    const h3 = prompts.at(-1)!;
    expect(h3["2730"].inputs.mode).toBe("I2VA");
    expect(h3["2568"].inputs.filename_prefix).toMatch(new RegExp(`^${STUDIO_FOLDER}/jade/reels/`));
    expect(String(h3["2678"].inputs.stack_data)).toContain("MiniMaxH3/h3_realism_people.safetensors");
    expect(vid.body.reel.videoJobs).toEqual([vid.body.result.promptId]);
  });

  it("mit hinterlegter Kamera-Referenz läuft es als REF2VA", async () => {
    expect((await post({ action: "settings", settings: { cameraVideo: "bild.png" } })).status).toBe(400);
    await post({ action: "settings", settings: { cameraVideo: "kamera.mp4" } });
    uploads.push("kamera.mp4");
    const { reels } = await (await (await import("@/app/api/studio/route")).GET()).json();
    const r = await post({ action: "video", id: reels[0].id });
    expect(r.body.error).toBeUndefined();
    expect(prompts.at(-1)!["2730"].inputs.mode).toBe("REF2VA");
  });

  it("gesperrte Inhalte und fehlende LoRAs starten keinen Job", async () => {
    const n = prompts.length;
    const bad = (await post({ action: "reel", draft: { ...DRAFT, outfit: "a see-through top" } })).body.reel;
    expect((await post({ action: "images", id: bad.id, count: 1 })).status).toBe(400);
    const raven = (await post({ action: "reel", draft: { ...DRAFT, figureId: "raven" } })).body.reel;
    const r = await post({ action: "images", id: raven.id, count: 1 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("krea2_raven_vale.safetensors");
    expect(prompts).toHaveLength(n);
  });

  it("Wechsel der Figur verwirft das Startbild der alten", async () => {
    const { getReels } = await import("@/lib/server/studio");
    const reel = (await getReels()).find((r) => r.start)!;
    const { body } = await post({ action: "reel", id: reel.id, draft: { ...reel.draft, figureId: "blair" } });
    expect(body.reel.start).toBeNull();
  });
});

describe("Strikte Trennung", () => {
  it("Ordnerliste und Statistik der Galerie kennen den Bereich nicht", async () => {
    const { listFolders, folderStats } = await import("@/lib/server/zip");
    expect((await listFolders()).some((f) => f.startsWith(STUDIO_FOLDER))).toBe(false);
    expect(Object.keys(await folderStats()).some((f) => f.startsWith(STUDIO_FOLDER))).toBe(false);
  });

  it("Bewertung und Löschen gehen nur für eigene Dateien", async () => {
    const clip = { subfolder: `${STUDIO_FOLDER}/jade/reels/2026-12-24`, filename: "milk_00001.mp4" };
    expect((await post({ action: "verdict", file: clip, verdict: "fav" })).body.verdicts).toEqual({ [`${clip.subfolder}/${clip.filename}`]: "fav" });
    expect((await post({ action: "verdict", file: { subfolder: "wai", filename: "a.png" }, verdict: "fav" })).status).toBe(400);
    expect((await post({ action: "delete", files: [{ subfolder: "wai", filename: "a.png" }] })).status).toBe(400);
    expect((await post({ action: "delete", files: [{ subfolder: `${STUDIO_FOLDER}/../wai`, filename: "a.png" }] })).status).toBe(400);
    expect(existsSync(path.join(out, "wai/a.png"))).toBe(true);
  });

  it("„Ganze Galerie löschen“ lässt den Bereich stehen", async () => {
    const { deleteFolder } = await import("@/lib/server/outputs");
    const r = await deleteFolder("");
    expect(r.deleted).toBe(2);
    expect(existsSync(path.join(out, "wai/a.png"))).toBe(false);
    expect(existsSync(path.join(out, START, "bild_00001_.png"))).toBe(true);
    expect(existsSync(path.join(out, STUDIO_FOLDER, "jade/reels/2026-12-24/milk_00001.mp4"))).toBe(true);
  });
});
