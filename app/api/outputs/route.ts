import path from "node:path";
import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { listMedia, resolveOutputFolder } from "@/lib/server/zip";

export const dynamic = "force-dynamic";

const AUDIO = /\.(wav|mp3|flac|ogg|m4a)$/i;

/**
 * GET /api/outputs?folder=Sedusa → { files: [{ subfolder, filename, size, mtime }] }
 *
 * Alle Bilder/Videos, die in diesem Ordner (samt Unterordnern) auf der Platte liegen – unabhängig vom
 * ComfyUI-Verlauf, der bei jedem Neustart von ComfyUI leer ist. Der Server fragt das beim Pod ab, um
 * einen dort gelöschten Ordner zurückzuholen (lib/server/podRestore.ts).
 */
export async function GET(req: NextRequest) {
  try {
    const folder = (req.nextUrl.searchParams.get("folder") ?? "").replace(/^\/+|\/+$/g, "");
    const dir = folder ? resolveOutputFolder(folder) : null;
    if (!dir) return badRequest("Ungültiger Ordner");
    const files = [];
    for (const f of await listMedia(dir)) {
      if (AUDIO.test(f.rel)) continue;
      const st = await fs.stat(f.abs).catch(() => null);
      if (!st) continue;
      const sub = path.dirname(f.rel).split(path.sep).filter((p) => p && p !== ".");
      files.push({ subfolder: [folder, ...sub].join("/"), filename: path.basename(f.rel), size: st.size, mtime: Math.round(st.mtimeMs) });
    }
    return Response.json({ files });
  } catch (err) {
    return errorResponse(err);
  }
}
