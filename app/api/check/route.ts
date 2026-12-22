import type { NextRequest } from "next/server";
import { megaActive } from "@/lib/mega";
import { CheckError, copyToCheck, deleteSet, dropItem, keepItem, listItems, listSets, mergeSets, purgeTrash, renameSet, resetSet, setCustomer, setOwn, titleFiles, undoItem } from "@/lib/server/check";
import { badRequest, errorResponse } from "@/lib/server/http";
import { listUploads, retargetUploads } from "@/lib/server/megaUploads";
import type { FileRef } from "@/lib/server/outputs";
import { patreonChats } from "@/lib/server/patreonChat";
import { outputDirAvailable } from "@/lib/server/zip";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/check           → { sets }   (je Set auch chatUrl/chatMissing: Patreon-Chat des Kunden)
 * GET /api/check?set=name  → { items, trash }
 */
export async function GET(req: NextRequest) {
  try {
    const set = req.nextUrl.searchParams.get("set");
    if (set) return Response.json(await listItems(set));
    const chat = await patreonChats();
    return Response.json({ sets: (await listSets()).map((s) => ({ ...s, ...chat(s.customer) })) });
  } catch (err) {
    return err instanceof CheckError ? badRequest(err.message) : errorResponse(err);
  }
}

/**
 * POST { action: "copy", folders?: ["wai"], files?: [{ filename, subfolder }], name?: "set",
 *        customers?: { wai: "Kunde" }, customer?: "Kunde" }                                     – aus der Galerie
 * POST { action: "customer", set, customer }                                                    – Kundenname eintragen/ändern
 * POST { action: "keep" | "drop" | "undo", set, file }                                          – ✓ / ✗ / Rückgängig
 * POST { action: "reset" | "purge" | "delete-set", set }
 * POST { action: "own", set, own: true | false }                                                – nach „Own“ legen / zurück
 * POST { action: "title", set, title }                                                         – alle Dateien durchbenennen: „Rapunzel“ → Rapunzel 1 …
 * POST { action: "rename", set, name }                                                          – Set umbenennen → { name }
 * POST { action: "merge", set, into }                                                           – Set in ein anderes legen
 */
/** Ein laufender Mega-Upload liest die Dateien des Sets – so lange bleibt es, wo es ist */
async function uploading(set: string): Promise<Response | null> {
  if (!(await listUploads()).some((u) => megaActive(u) && u.set === set)) return null;
  return badRequest(`„${set}“ wird gerade zu Mega hochgeladen – bitte warten, bis der Upload fertig ist`);
}

export async function POST(req: NextRequest) {
  try {
    const b = (await req.json()) as { action?: string; set?: string; file?: string; folders?: unknown; files?: FileRef[]; name?: string; customers?: unknown; customer?: unknown; into?: unknown; own?: unknown; title?: unknown };
    const set = String(b.set ?? "");
    const file = String(b.file ?? "");
    switch (b.action) {
      // „move“: Name der Aktion vor dem Umstellen auf Kopieren (noch offene alte Tabs)
      case "copy":
      case "move":
        if (!(await outputDirAvailable())) return badRequest("Ausgabeordner nicht gefunden (OUTPUT_DIR)");
        return Response.json(
          await copyToCheck({
            folders: Array.isArray(b.folders) ? b.folders.map(String) : [],
            files: Array.isArray(b.files) ? b.files.slice(0, 20_000) : [],
            name: b.name,
            customers: b.customers && typeof b.customers === "object" && !Array.isArray(b.customers) ? (b.customers as Record<string, unknown>) : {},
            customer: b.customer,
          }),
        );
      case "customer":
        return Response.json({ ok: true, customer: await setCustomer(set, b.customer) });
      case "own":
        return Response.json({ ok: true, own: await setOwn(set, b.own === true) });
      case "keep":
        await keepItem(set, file);
        return Response.json({ ok: true });
      case "drop":
        await dropItem(set, file);
        return Response.json({ ok: true });
      case "undo":
        await undoItem(set, file);
        return Response.json({ ok: true });
      case "reset":
        await resetSet(set);
        return Response.json({ ok: true });
      case "purge":
        return Response.json({ ok: true, purged: await purgeTrash(set) });
      case "delete-set":
        await deleteSet(set);
        return Response.json({ ok: true });
      case "title": {
        const blocked = await uploading(set);
        if (blocked) return blocked;
        return Response.json({ ok: true, ...(await titleFiles(set, b.title)) });
      }
      case "rename": {
        const blocked = await uploading(set);
        if (blocked) return blocked;
        const name = await renameSet(set, b.name);
        await retargetUploads(set, name);
        return Response.json({ ok: true, name });
      }
      case "merge": {
        const into = String(b.into ?? "");
        const blocked = await uploading(set);
        if (blocked) return blocked;
        const r = await mergeSets(set, into);
        await retargetUploads(set, into);
        return Response.json({ ok: true, into, ...r });
      }
      default:
        return badRequest("Unbekannte Aktion");
    }
  } catch (err) {
    return err instanceof CheckError ? badRequest(err.message) : errorResponse(err);
  }
}
