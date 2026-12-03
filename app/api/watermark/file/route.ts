import type { NextRequest } from "next/server";
import { serveFile } from "@/lib/server/localFile";
import { getWatermark, watermarkFilePath } from "@/lib/server/watermark";

export const dynamic = "force-dynamic";

/** Das aktuelle Wasserzeichen-Bild (für die Anzeige in den Einstellungen) */
export async function GET(req: NextRequest) {
  const abs = watermarkFilePath((await getWatermark()).file);
  if (!abs) return new Response("Kein Wasserzeichen", { status: 404 });
  return serveFile(abs, req).catch(() => new Response("Kein Wasserzeichen", { status: 404 }));
}
