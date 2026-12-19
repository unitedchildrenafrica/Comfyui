import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { MoveError, deleteFiles, deleteFolder, deleteFolders, moveStraySet, straySets, type FileRef } from "@/lib/server/outputs";
import { outputDirAvailable } from "@/lib/server/zip";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** DELETE /api/files?filename=…&subfolder=… – löscht eine Ausgabe-Datei (Bild/Video). */
export async function DELETE(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  if (!(await outputDirAvailable())) return badRequest("Ausgabeordner nicht gefunden (OUTPUT_DIR)");
  const r = await deleteFiles([{ filename: p.get("filename") ?? "", subfolder: p.get("subfolder") ?? "" }]);
  if (r.failed.length) return badRequest(`Löschen fehlgeschlagen: ${r.failed[0]}`);
  return Response.json({ ok: true });
}

/**
 * GET /api/files?stray=1 → { sets: [{ name, target, from, count }] } – Sets, deren Ordnername früher
 * verworfen wurde und die deshalb im Standard-Ordner liegen (nur Server-Modus, sonst leer)
 */
export async function GET(req: NextRequest) {
  try {
    if (!req.nextUrl.searchParams.get("stray")) return badRequest("Unbekannte Abfrage");
    if (!(await outputDirAvailable())) return Response.json({ sets: [] });
    return Response.json({ sets: (await straySets()).map((s) => ({ name: s.name, target: s.target, from: s.from, count: s.files.length })) });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * POST { action: "move-set", folder: "Laras_Set_Strand" }       – so ein Set in seinen eigenen Ordner verschieben
 * POST { action: "delete", files: [{ filename, subfolder }] }   – ausgewählte Dateien
 * POST { action: "delete-folder", folder: "wai" }               – ganzer Ordner
 * POST { action: "delete-folder", folder: "", all: true }       – komplette Galerie
 * POST { action: "delete-folders", folders: ["wai", "pony"] }    – mehrere Ordner auf einmal
 */
export async function POST(req: NextRequest) {
  try {
    if (!(await outputDirAvailable())) return badRequest("Ausgabeordner nicht gefunden (OUTPUT_DIR)");
    const body = (await req.json()) as { action?: string; files?: FileRef[]; folder?: string; folders?: unknown; all?: boolean };
    if (body.action === "move-set") {
      try {
        return Response.json(await moveStraySet(String(body.folder ?? "")));
      } catch (err) {
        if (err instanceof MoveError) return badRequest(err.message);
        throw err;
      }
    }
    if (body.action === "delete") {
      if (!Array.isArray(body.files) || !body.files.length) return badRequest("Keine Dateien gewählt");
      return Response.json(await deleteFiles(body.files));
    }
    if (body.action === "delete-folder") {
      const folder = (body.folder ?? "").trim();
      // Alles löschen nur mit ausdrücklichem all: true
      if (!folder && body.all !== true) return badRequest("Ordner fehlt");
      return Response.json(await deleteFolder(folder));
    }
    if (body.action === "delete-folders") {
      const folders = Array.isArray(body.folders) ? body.folders.map(String) : [];
      if (!folders.length) return badRequest("Keine Ordner gewählt");
      try {
        return Response.json(await deleteFolders(folders));
      } catch (err) {
        return badRequest((err as Error).message);
      }
    }
    return badRequest("Unbekannte Aktion");
  } catch (err) {
    return errorResponse(err);
  }
}
