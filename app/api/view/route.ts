import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { fetchFromPods } from "@/lib/server/comfy";
import { errorResponse } from "@/lib/server/http";
import { serveFile, thumbnail } from "@/lib/server/localFile";
import { podFor, promptPodId, serverMode } from "@/lib/server/podLink";
import { refCopyPath } from "@/lib/server/refs";
import { favStorePath } from "@/lib/server/favStore";
import { resolveOutputFile } from "@/lib/server/zip";
import { mirroredOwner } from "@/lib/server/mirror";
import { WatermarkError, applyWatermark } from "@/lib/server/watermark";
import { isCutFolder } from "@/lib/cut";

export const dynamic = "force-dynamic";

/** Reicht /view von ComfyUI durch (inkl. Range für Video-Seeking am iPhone). */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const qs = new URLSearchParams({
      filename: p.get("filename") ?? "",
      subfolder: p.get("subfolder") ?? "",
      type: p.get("type") === "input" || p.get("type") === "temp" ? p.get("type")! : "output",
    });
    // Download mit Wasserzeichen (Galerie-Schalter): Ausgabe-Bild in voller Größe, Format bleibt
    if (p.get("download") && p.get("wm") === "1" && qs.get("type") === "output") {
      const abs = resolveOutputFile(qs.get("subfolder")!, qs.get("filename")!);
      if (abs && /\.(png|jpe?g|webp)$/i.test(abs) && (await fs.stat(abs).then((s) => s.isFile(), () => false))) {
        try {
          const { data } = await applyWatermark(abs);
          return new Response(new Uint8Array(data), {
            headers: {
              "content-type": abs.toLowerCase().endsWith(".png") ? "image/png" : abs.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg",
              "content-length": String(data.length),
              "content-disposition": `attachment; filename="${qs.get("filename")!.replace(/"/g, "")}"`,
              "cache-control": "no-store",
            },
          });
        } catch (err) {
          if (!(err instanceof WatermarkError)) throw err;
          // Logo fehlt oder kaputt → Original, aber erkennbar: Dateiname „…_OHNE-Wasserzeichen“ und Header
          const name = qs.get("filename")!.replace(/"/g, "");
          const dot = name.lastIndexOf(".");
          const marked = dot > 0 ? `${name.slice(0, dot)}_OHNE-Wasserzeichen${name.slice(dot)}` : `${name}_OHNE-Wasserzeichen`;
          return await serveFile(abs, req, {
            "content-disposition": `attachment; filename="${marked}"`,
            "x-watermark": "none",
            "x-watermark-error": encodeURIComponent(err.message),
            "cache-control": "no-store",
          });
        }
      }
    }
    // preview=webp;75 → ComfyUI liefert ein komprimiertes Vorschaubild (Galerie-Kacheln)
    const preview = p.get("preview");
    if (preview && /^(webp|jpeg);\d{1,3}$/.test(preview)) qs.set("preview", preview);
    // Server-Modus: gespiegelte Ausgaben direkt von der eigenen Platte (geht auch ohne Pod)
    if (serverMode() && qs.get("type") === "output") {
      const abs = resolveOutputFile(qs.get("subfolder")!, qs.get("filename")!);
      const exists = abs ? await fs.stat(abs).then((s) => s.isFile(), () => false) : false;
      // Gleicher Name, aber anderer Job (neuer Pod zählt wieder ab 00001) → nicht die alte Kopie zeigen
      const wanted = p.get("v");
      const owner = exists && wanted ? await mirroredOwner({ subfolder: qs.get("subfolder")!, filename: qs.get("filename")! }) : null;
      if (abs && exists && !(owner && wanted && owner !== wanted)) {
        const disposition: Record<string, string> = p.get("download")
          ? { "content-disposition": `attachment; filename="${qs.get("filename")!.replace(/"/g, "")}"` }
          : {};
        if (preview && /\.(png|jpe?g|webp)$/i.test(abs)) {
          const q = Math.min(100, Math.max(1, Number(preview.split(";")[1]) || 70));
          const buf = await thumbnail(abs, q).catch(() => null);
          if (buf) return new Response(new Uint8Array(buf), { headers: { "content-type": "image/webp", "cache-control": "private, max-age=86400" } });
        }
        return await serveFile(abs, req, disposition);
      }
    }
    // Pod-Modus: fertige Schnitte (lib/cut.ts) hat die App selbst in den Ausgabeordner geschrieben
    if (!serverMode() && qs.get("type") === "output" && isCutFolder(qs.get("subfolder")!)) {
      const abs = resolveOutputFile(qs.get("subfolder")!, qs.get("filename")!);
      if (abs && (await fs.stat(abs).then((s) => s.isFile(), () => false))) {
        return await serveFile(abs, req, p.get("download") ? { "content-disposition": `attachment; filename="${qs.get("filename")!.replace(/"/g, "")}"` } : {});
      }
    }
    // Gesicherte Favoriten (aus der Galerie gelöscht) kommen aus dem Favoriten-Speicher
    if (p.get("type") === "favorite") {
      const abs = favStorePath(p.get("subfolder") ?? "", p.get("filename") ?? "");
      if (!abs || !(await fs.stat(abs).then((s) => s.isFile(), () => false))) return new Response("Nicht gefunden", { status: 404 });
      if (preview && /\.(png|jpe?g|webp)$/i.test(abs)) {
        const q = Math.min(100, Math.max(1, Number(preview.split(";")[1]) || 70));
        const buf = await thumbnail(abs, q).catch(() => null);
        if (buf) return new Response(new Uint8Array(buf), { headers: { "content-type": "image/webp", "cache-control": "private, max-age=86400" } });
      }
      const name = (p.get("filename") ?? "").replace(/"/g, "");
      return await serveFile(abs, req, p.get("download") ? { "content-disposition": `attachment; filename="${name}"` } : {});
    }
    // Server-Modus: Referenzen (input) aus der Kopie auf dem Server – auch ohne bzw. mit neuem Pod
    if (serverMode() && qs.get("type") === "input") {
      const rel = [qs.get("subfolder"), qs.get("filename")].filter(Boolean).join("/");
      const abs = refCopyPath(rel);
      if (abs && (await fs.stat(abs).then((s) => s.isFile(), () => false))) return await serveFile(abs, req, {});
    }
    const headers: Record<string, string> = {};
    const range = req.headers.get("range");
    if (range) headers.range = range;
    // Pod des Jobs zuerst (bei mehreren Pods), Referenzen liegen auf dem Video-Pod
    const prefer = [p.get("v") ? promptPodId(p.get("v")!) : null, qs.get("type") === "input" ? podFor("video")?.id : null];
    const res = await fetchFromPods(`/view?${qs}`, { headers, timeoutMs: 120_000 }, prefer);
    const out = new Headers();
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified"]) {
      const v = res.headers.get(h);
      if (v) out.set(h, v);
    }
    if (!out.has("accept-ranges")) out.set("accept-ranges", "bytes");
    out.set("cache-control", "private, max-age=3600");
    if (p.get("download")) out.set("content-disposition", `attachment; filename="${qs.get("filename")!.replace(/"/g, "")}"`);
    return new Response(res.body, { status: res.status, headers: out });
  } catch (err) {
    return errorResponse(err);
  }
}
