import { PassThrough, Readable } from "node:stream";
import archiver from "archiver";
import { streamWatermarkZip } from "./watermarkZip";
import type { OutputFile } from "./zip";

/** ZIP-Download als Datenstrom (ohne Kompression), optional mit Wasserzeichen auf den Bildern */
export function zipResponse(req: Request, files: OutputFile[], name: string, wm = false) {
  let out: PassThrough;
  if (wm) {
    // Wasserzeichen: Bild für Bild, gebremst vom Download (siehe streamWatermarkZip)
    out = streamWatermarkZip(files, { signal: req.signal });
  } else {
    // store = ohne Kompression: PNG/MP4 sind schon komprimiert, so geht es schnell
    const zip = archiver("zip", { store: true, forceZip64: files.reduce((s, f) => s + f.size, 0) > 3.9e9 });
    out = new PassThrough();
    const target = out;
    zip.on("error", (err) => target.destroy(err));
    zip.pipe(out);
    for (const f of files) zip.file(f.abs, { name: f.rel });
    zip.finalize();
    req.signal.addEventListener("abort", () => zip.abort());
  }

  return new Response(Readable.toWeb(out) as ReadableStream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
