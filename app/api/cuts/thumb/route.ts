import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { clipThumb } from "@/lib/server/cuts";
import { errorResponse } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * GET ?filename=…&subfolder=…&t=1.5 → kleines JPEG des Videos an dieser Stelle (Bildstreifen der
 * Schnitt-Timeline). 404, wenn die Datei nicht auf diesem Rechner liegt oder ffmpeg fehlt.
 */
export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const file = await clipThumb(p.get("subfolder") ?? "", p.get("filename") ?? "", Number(p.get("t") ?? 0));
    if (!file) return new Response("Kein Vorschaubild", { status: 404 });
    const data = await fs.readFile(file);
    return new Response(new Uint8Array(data), { headers: { "content-type": "image/jpeg", "content-length": String(data.length), "cache-control": "private, max-age=86400" } });
  } catch (err) {
    return errorResponse(err);
  }
}
