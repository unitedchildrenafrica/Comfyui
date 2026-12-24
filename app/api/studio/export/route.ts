import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { StudioError } from "@/lib/server/studio";
import { exportPosts } from "@/lib/server/studioPosts";

export const dynamic = "force-dynamic";

/** GET /api/studio/export?ids=a,b → ZIP, je Post ein Ordner mit Video und caption.txt */
export async function GET(req: NextRequest) {
  try {
    return await exportPosts(req, (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean));
  } catch (err) {
    return err instanceof StudioError ? badRequest(err.message) : errorResponse(err);
  }
}
