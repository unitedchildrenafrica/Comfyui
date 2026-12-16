import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { deleteExport, exportParts } from "@/lib/server/cuts";
import { badRequest, errorResponse } from "@/lib/server/http";
import { serveFile } from "@/lib/server/localFile";
import { zipResponse } from "@/lib/server/zipResponse";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

/**
 * Einzeln exportierte Clips eines Schnitts (liegen außerhalb der Galerie).
 * GET ?id=<Schnitt>&export=<Export>&n=0[&download=1] → ein Clip (mit Range, zum Ansehen oder Laden)
 * GET ?id=…&export=…&zip=1                           → alle Clips als ZIP
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const set = await exportParts(p.get("id") ?? "", p.get("export") ?? "");
    if (!set) return new Response("Diesen Export gibt es nicht mehr", { status: 404 });
    if (p.get("zip")) {
      const files = [];
      for (const f of set.files) {
        const st = await fs.stat(f.abs).catch(() => null);
        if (st?.isFile()) files.push({ abs: f.abs, rel: f.filename, size: st.size });
      }
      if (!files.length) return new Response("Die Dateien gibt es nicht mehr", { status: 404 });
      return zipResponse(req, files, `${set.name}.zip`);
    }
    const file = set.files[Number(p.get("n") ?? "x")];
    if (!file) return badRequest("Clip-Nummer fehlt");
    return await serveFile(file.abs, req, p.get("download") ? { "content-disposition": `attachment; filename="${file.filename}"` } : {});
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return new Response("Die Datei gibt es nicht mehr", { status: 404 });
    return errorResponse(err);
  }
}

/** DELETE ?id=&export= → Export samt Dateien löschen */
export async function DELETE(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    return Response.json({ deleted: await deleteExport(p.get("id") ?? "", p.get("export") ?? "") });
  } catch (err) {
    return errorResponse(err);
  }
}
