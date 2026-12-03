import type { NextRequest } from "next/server";
import type { AnimateTemplate } from "@/lib/animate";
import { deleteTemplate, upsertTemplate } from "@/lib/server/animate";
import { badRequest, errorResponse } from "@/lib/server/http";
import { getAnimateTemplates } from "@/lib/server/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ templates: await getAnimateTemplates() });
  } catch (err) {
    return errorResponse(err);
  }
}

/** { template } – anlegen (ohne id) oder ändern */
export async function PUT(req: NextRequest) {
  try {
    const { template } = (await req.json()) as { template?: Partial<AnimateTemplate> };
    if (!template || typeof template !== "object") return badRequest("Vorlage fehlt");
    return Response.json(await upsertTemplate(template));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get("id");
    if (!id) return badRequest("id fehlt");
    return Response.json({ templates: await deleteTemplate(id) });
  } catch (err) {
    return errorResponse(err);
  }
}
