import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { errorResponse } from "@/lib/server/http";
import { WatermarkError, applyWatermark } from "@/lib/server/watermark";
import { resolveOutputFile } from "@/lib/server/zip";

export const dynamic = "force-dynamic";

/**
 * Vorschau: Galerie-Bild (?subfolder=&filename=) bzw. ohne Bild eine graue Fläche 1024×1536 mit
 * Wasserzeichen, verkleinert auf höchstens 900 px (nur zum Ansehen, nicht der Download).
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  try {
    const sharp = (await import("sharp")).default;
    let input: string | Buffer | null = null;
    const filename = p.get("filename");
    if (filename) {
      const abs = resolveOutputFile(p.get("subfolder") ?? "", filename);
      if (abs && /\.(png|jpe?g|webp)$/i.test(abs) && (await fs.stat(abs).then((s) => s.isFile(), () => false))) input = abs;
    }
    input ??= await sharp({ create: { width: 1024, height: 1536, channels: 3, background: { r: 90, g: 96, b: 110 } } }).png().toBuffer();
    const { data } = await applyWatermark(input);
    const small = await sharp(data).resize(900, 900, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    return new Response(new Uint8Array(small), { headers: { "content-type": "image/webp", "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof WatermarkError) return Response.json({ error: err.message }, { status: 400 });
    return errorResponse(err);
  }
}
