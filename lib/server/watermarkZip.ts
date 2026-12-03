import { PassThrough, Readable } from "node:stream";
import archiver from "archiver";
import { WatermarkError, applyWatermark } from "./watermark";

const IMAGE = /\.(png|jpe?g|webp)$/i;

export interface ZipFile {
  abs: string;
  rel: string;
  size: number;
}

/** Fertiges Bild als Datenstrom in 64-KB-Häppchen: archiver liest dann nur so schnell, wie der Download abfließt */
function chunks(data: Buffer, size = 64 * 1024): Readable {
  return Readable.from(
    (function* () {
      for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
    })(),
  );
}

/**
 * ZIP mit Wasserzeichen auf den Bildern (Videos/Audio unverändert). Bild für Bild: das nächste wird erst
 * gerechnet, wenn das vorige ins ZIP geflossen ist – bei langsamem Handy-Download wartet der Server, statt
 * alle Bilder im Speicher zu sammeln. Fehlende Dateien und Abbrüche beenden das Warten (nichts hängt).
 */
export function streamWatermarkZip(
  files: ZipFile[],
  opts: { signal: AbortSignal; apply?: (abs: string) => Promise<{ data: Buffer }> },
): PassThrough {
  const apply = opts.apply ?? applyWatermark;
  const zip = archiver("zip", { store: true, forceZip64: files.reduce((s, f) => s + f.size, 0) > 3.9e9 });
  const out = new PassThrough();
  zip.on("error", (err) => out.destroy(err));
  zip.pipe(out);
  let aborted = false;
  opts.signal.addEventListener("abort", () => {
    aborted = true;
    zip.abort();
  });
  const errors: string[] = [];
  /** Warten, bis der Eintrag fertig ist – oder eine Warnung/ein Fehler/der Abbruch kommt */
  const packed = (rel: string) =>
    new Promise<void>((resolve) => {
      const done = () => {
        zip.off("entry", done);
        zip.off("warning", warn);
        zip.off("error", done);
        opts.signal.removeEventListener("abort", done);
        resolve();
      };
      const warn = (err: Error) => {
        errors.push(`${rel}: ${err.message}`);
        done();
      };
      zip.on("entry", done);
      zip.on("warning", warn);
      zip.on("error", done);
      opts.signal.addEventListener("abort", done);
    });
  void (async () => {
    for (const f of files) {
      if (aborted) return;
      if (IMAGE.test(f.abs)) {
        try {
          const { data } = await apply(f.abs);
          if (aborted) return;
          const done = packed(f.rel);
          zip.append(chunks(data), { name: f.rel });
          await done;
          continue;
        } catch (err) {
          errors.push(`${f.rel}: ${err instanceof WatermarkError ? err.message : (err as Error).message}`);
        }
      }
      if (aborted) return;
      const done = packed(f.rel);
      zip.file(f.abs, { name: f.rel });
      await done;
    }
    if (aborted) return;
    if (errors.length) zip.append(`Ohne Wasserzeichen (Fehler):\n\n${errors.join("\n")}\n`, { name: "WASSERZEICHEN-FEHLER.txt" });
    zip.finalize();
  })().catch((err) => out.destroy(err));
  return out;
}
