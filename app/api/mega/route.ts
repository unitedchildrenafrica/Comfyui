import type { NextRequest } from "next/server";
import { CheckError, customerOf, setFiles } from "@/lib/server/check";
import { badRequest, errorResponse } from "@/lib/server/http";
import { MegaError, megaBackend } from "@/lib/server/megaBackend";
import { getMegaMessages, saveMegaMessages } from "@/lib/server/megaMessages";
import { patreonChats } from "@/lib/server/patreonChat";
import { cancelUpload, forgetUpload, listUploads, startUpload } from "@/lib/server/megaUploads";
import { applyWatermark, watermarkReady } from "@/lib/server/watermark";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const fail = (err: unknown) => (err instanceof MegaError || err instanceof CheckError ? badRequest(err.message) : errorResponse(err));

/**
 * GET /api/mega                          → { connected, email, uploads }
 * GET /api/mega?folders=1[&id=…][&fresh=1] → { path, folders }   (id leer = oberste Ebene)
 * GET /api/mega?messages=1                → { messages }        (Texte für die Nachricht an den Kunden)
 */
export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    if (q.get("messages")) return Response.json({ messages: await getMegaMessages() });
    const mega = await megaBackend();
    if (q.get("folders")) return Response.json(await mega.folders(q.get("id") || null, q.get("fresh") === "1"));
    const chat = await patreonChats();
    const uploads = await Promise.all(
      (await listUploads()).map(async (u) => {
        // wurde der Kunde im Check inzwischen korrigiert, gilt der neue Name
        const customer = (u.set && (await customerOf(u.set))) || u.customer;
        return { ...u, customer, ...chat(customer ?? "") };
      }),
    );
    return Response.json({ ...(await mega.status()), uploads });
  } catch (err) {
    return fail(err);
  }
}

/**
 * POST { action: "login", email, password, code? } | { action: "logout" }
 * POST { action: "mkdir", parentId, name }                              → { folder }
 * POST { action: "upload", set, name, targetId, targetPath, wm? }       → { upload }   (Set aus dem Check-Tab)
 * POST { action: "cancel" | "forget", id }
 * POST { action: "messages", messages: string[] }                       → { messages }
 */
export async function POST(req: NextRequest) {
  try {
    const b = (await req.json()) as Record<string, unknown>;
    const mega = await megaBackend();
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    switch (b.action) {
      case "login":
        await mega.login(str(b.email), str(b.password), str(b.code) || undefined);
        return Response.json(await mega.status());
      case "logout":
        await mega.logout();
        return Response.json({ ok: true });
      case "mkdir":
        return Response.json({ folder: await mega.mkdir(str(b.parentId) || null, str(b.name)) });
      case "upload": {
        if (!(await mega.status()).connected) return badRequest("Nicht bei Mega angemeldet");
        const set = str(b.set);
        const files = (await setFiles(set)).map((f) => ({ abs: f.abs, name: f.rel.slice(set.length + 1), size: f.size }));
        if (!files.length) return badRequest("Set ist leer");
        const wm = b.wm === true;
        if (wm && !(await watermarkReady())) return badRequest("Kein Wasserzeichen eingerichtet (Einstellungen → Wasserzeichen)");
        const upload = await startUpload(
          { name: str(b.name) || set, targetId: str(b.targetId) || null, targetPath: str(b.targetPath), files, wm, customer: await customerOf(set), set },
          { open: (parentId, name) => mega.open(parentId, name), apply: applyWatermark },
        ).catch((err) => {
          throw new MegaError((err as Error).message);
        });
        return Response.json({ upload });
      }
      case "cancel":
        return Response.json({ ok: await cancelUpload(str(b.id)) });
      case "forget":
        return Response.json({ ok: await forgetUpload(str(b.id)) });
      case "messages":
        if (!Array.isArray(b.messages)) return badRequest("Texte fehlen");
        return Response.json({ messages: await saveMegaMessages(b.messages) });
      default:
        return badRequest("Unbekannte Aktion");
    }
  } catch (err) {
    return fail(err);
  }
}
