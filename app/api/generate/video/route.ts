import type { NextRequest } from "next/server";
import { refLimitError } from "@/lib/h3refs";
import { applyLibrary, cleanLibrary, cleanPick } from "@/lib/refLibrary";
import { badRequest, errorResponse } from "@/lib/server/http";
import { BatchParseError, SpreadError, submitVideoBatch, submitVideoJob } from "@/lib/server/submit";
import type { H3Settings } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    // spread: Batch auf alle passenden Pods verteilen statt nur auf den Video-Pod
    const { settings, spread } = (await req.json()) as { settings: H3Settings; spread?: unknown };
    if (!settings?.mode) return badRequest("Ungültige Einstellungen");
    // Im Batch prüft der Parser jeden Clip mit seinem eigenen Ref-Tab
    if (settings.promptInput === "batch") return Response.json(await submitVideoBatch(settings, { spread: spread === true }));
    // Ref-Bibliothek: Auswahl + Namen im Prompt („<Mia Uniform>“) zu Referenzen und <Picture n> auflösen
    const library = settings.refSource === "library" ? cleanLibrary(settings.refLibrary) : null;
    const job = library ? applyLibrary(settings, library, cleanPick(settings.refPick, library)).settings : settings;
    const limit = refLimitError(job.refs ?? []);
    if (limit) return badRequest(library ? `${limit} pro Prompt – in der Ref-Bibliothek sind ${job.refs.length} gewählt` : limit);
    const single = await submitVideoJob(job);
    return Response.json({ ...single, promptIds: [single.promptId], seeds: [single.seed] });
  } catch (err) {
    if (err instanceof BatchParseError) return badRequest(err.message, { batchErrors: err.errors });
    if (err instanceof SpreadError) return badRequest(err.message);
    return errorResponse(err);
  }
}
