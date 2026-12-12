import { PassThrough, Readable } from "node:stream";
import archiver from "archiver";
import type { NextRequest } from "next/server";
import { badRequest, errorResponse } from "@/lib/server/http";
import { collectRefZip } from "@/lib/server/refZip";
import type { RefZipScope } from "@/lib/refZip";

export const dynamic = "force-dynamic";
export const maxDuration = 3600;

/**
 * GET /api/refs/zip            → alle Refs (jeder Tab, Tab Extra, Tab-Gruppen, übrige) als ZIP, Originalgröße
 * GET /api/refs/zip?tab=3      → nur Tab 3 (tab=0: Tab Extra)
 * GET /api/refs/zip?lib=1      → nur die Ref-Bibliothek (Ordner und Namen wie in der App)
 * &info=1                      → { files, bytes, missing } statt ZIP
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const tabParam = p.get("tab");
  let scope: RefZipScope = { scope: "all" };
  if (p.get("lib")) scope = { scope: "library" };
  else if (tabParam !== null) {
    const tab = Number(tabParam);
    if (!Number.isInteger(tab) || tab < 0 || tab > 100) return badRequest("Ungültiger Tab");
    scope = { scope: "tab", tab };
  }
  try {
    const { files, missing } = await collectRefZip(scope);
    if (p.get("info")) return Response.json({ files: files.length, bytes: files.reduce((s, f) => s + f.size, 0), missing });
    if (!files.length && !missing.length) return badRequest("Keine Referenzen");

    const zip = archiver("zip", { store: true, forceZip64: files.reduce((s, f) => s + f.size, 0) > 3.9e9 });
    const out = new PassThrough();
    zip.on("error", (err) => out.destroy(err));
    zip.pipe(out);
    for (const f of files) {
      if (f.abs) zip.file(f.abs, { name: f.zipPath });
      else if (f.data) zip.append(f.data, { name: f.zipPath });
    }
    if (missing.length)
      zip.append(`Diese Referenzen gibt es weder auf dem Server noch auf einem Pod:\n\n${missing.join("\n")}\n`, { name: "FEHLT.txt" });
    zip.finalize();
    req.signal.addEventListener("abort", () => zip.abort());
    const name = scope.scope === "tab" ? (scope.tab === 0 ? "refs_tab_extra" : `refs_tab_${scope.tab}`) : scope.scope === "library" ? "refs_bibliothek" : "refs_alle";
    return new Response(Readable.toWeb(out) as ReadableStream, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${name}_${new Date().toISOString().slice(0, 10)}.zip"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
