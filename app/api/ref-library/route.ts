import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { getRefLibrary, saveRefLibrary } from "@/lib/server/refLibrary";

export const dynamic = "force-dynamic";

/** Ref-Bibliothek: { items, pick } – leer, solange noch nichts hochgeladen wurde */
export async function GET() {
  try {
    const data = await getRefLibrary();
    return Response.json({ items: data?.items ?? [], pick: data?.pick ?? [], updatedAt: data?.updatedAt ?? null });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json()) as { items?: unknown; pick?: unknown };
    const saved = await saveRefLibrary(body.items, body.pick);
    if (!saved) return badRequest("Ungültige Ref-Bibliothek");
    return Response.json(saved);
  } catch (err) {
    return errorResponse(err);
  }
}
