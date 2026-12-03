import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { WatermarkError, getWatermark, saveWatermark, saveWatermarkFile, watermarkReady } from "@/lib/server/watermark";

export const dynamic = "force-dynamic";

const state = async () => ({ settings: await getWatermark(), ready: await watermarkReady() });
const fail = (err: unknown) => (err instanceof WatermarkError ? badRequest(err.message) : errorResponse(err));

/** GET → { settings, ready } */
export async function GET() {
  try {
    return Response.json(await state());
  } catch (err) {
    return fail(err);
  }
}

/** PUT { …Einstellungen } – Teil-Änderungen erlaubt */
export async function PUT(req: NextRequest) {
  try {
    await saveWatermark(await req.json());
    return Response.json(await state());
  } catch (err) {
    return fail(err);
  }
}

/** POST ?name=logo.png, Body = Bilddatei → wird das neue Wasserzeichen */
export async function POST(req: NextRequest) {
  try {
    const data = Buffer.from(await req.arrayBuffer());
    if (!data.length) return badRequest("Keine Datei");
    const file = await saveWatermarkFile(req.nextUrl.searchParams.get("name") ?? "wasserzeichen.png", data);
    await saveWatermark({ file, enabled: true });
    return Response.json(await state());
  } catch (err) {
    return fail(err);
  }
}
