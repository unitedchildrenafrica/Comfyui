import type { NextRequest } from "next/server";
import { checkKind } from "@/lib/check";
import { checkFilePath } from "@/lib/server/check";
import { badRequest, errorResponse } from "@/lib/server/http";
import { serveFile, thumbnail } from "@/lib/server/localFile";

export const dynamic = "force-dynamic";

/** GET /api/check/file?set=…&name=…[&thumb=1][&download=1] */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const name = p.get("name") ?? "";
  const abs = checkFilePath(p.get("set") ?? "", name);
  if (!abs) return badRequest("Ungültige Datei");
  try {
    if (p.get("thumb") && checkKind(name) === "image") {
      const buf = await thumbnail(abs, 70).catch((err) => {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") throw err;
        return null;
      });
      if (buf) return new Response(new Uint8Array(buf), { headers: { "content-type": "image/webp", "cache-control": "private, max-age=86400" } });
    }
    const extra: Record<string, string> = p.get("download") ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } : {};
    return await serveFile(abs, req, extra);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return Response.json({ error: "Datei gibt es nicht mehr" }, { status: 404 });
    return errorResponse(err);
  }
}
