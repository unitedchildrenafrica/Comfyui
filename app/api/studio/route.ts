import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import {
  StudioError,
  chooseStart,
  getFigures,
  getReels,
  getStudioSettings,
  getVerdicts,
  removeFigure,
  removeReel,
  removeStudioFiles,
  saveFigure,
  saveReel,
  saveStudioSettings,
  setVerdict,
  startImages,
  startVideo,
} from "@/lib/server/studio";
import { clearStats, getPosts, getStats, importStats, removePost, savePost } from "@/lib/server/studioPosts";
import { BatchParseError, PreflightError } from "@/lib/server/submit";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** GET /api/studio → { figures, reels, verdicts, settings, posts, stats } */
export async function GET() {
  try {
    const [figures, reels, verdicts, settings, posts, stats] = await Promise.all([getFigures(), getReels(), getVerdicts(), getStudioSettings(), getPosts(), getStats()]);
    return Response.json({ figures, reels, verdicts, settings, posts, stats });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * POST { action, … }
 *  figure { figure, isNew? } · figure-reset { id }
 *  reel { id?, draft } · reel-delete { id } · start { id, file | null }
 *  images { id, count } · video { id, useCamera? }
 *  verdict { file, verdict | null } · delete { files } · settings { settings }
 *  post { post } · post-delete { id } · stats { figureId, csv } · stats-clear { figureId }
 */
export async function POST(req: NextRequest) {
  try {
    const b = (await req.json().catch(() => null)) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const id = String(b?.id ?? "");
    switch (b?.action) {
      case "figure":
        return Response.json({ figure: await saveFigure(b.figure ?? {}, b.isNew === true) });
      case "figure-reset":
        await removeFigure(id);
        return Response.json({ ok: true });
      case "reel":
        return Response.json({ reel: await saveReel({ id: id || undefined, draft: b.draft ?? {} }) });
      case "reel-delete":
        await removeReel(id);
        return Response.json({ ok: true });
      case "start":
        return Response.json({ reel: await chooseStart(id, b.file ?? null) });
      case "images":
        return Response.json(await startImages(id, Number(b.count) || 4));
      case "video":
        return Response.json(await startVideo(id, { useCamera: b.useCamera !== false }));
      case "verdict":
        return Response.json({ verdicts: await setVerdict(b.file, b.verdict ?? null) });
      case "delete":
        return Response.json(await removeStudioFiles(b.files));
      case "settings":
        return Response.json({ settings: await saveStudioSettings(b.settings ?? {}) });
      case "post":
        return Response.json({ post: await savePost(b.post ?? {}) });
      case "post-delete":
        await removePost(id);
        return Response.json({ ok: true });
      case "stats":
        return Response.json(await importStats(String(b.figureId ?? ""), String(b.csv ?? "")));
      case "stats-clear":
        return Response.json({ stats: await clearStats(String(b.figureId ?? "")) });
      default:
        return badRequest("Unbekannte Aktion");
    }
  } catch (err) {
    if (err instanceof StudioError || err instanceof PreflightError || err instanceof BatchParseError) return badRequest(err.message);
    return errorResponse(err);
  }
}
