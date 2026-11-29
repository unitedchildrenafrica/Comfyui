import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { type MediaFile, getHistory } from "@/lib/server/history";
import { errorResponse } from "@/lib/server/http";
import { deletedMap, isDeleted, listMirrored } from "@/lib/server/mirror";
import { serverMode } from "@/lib/server/podLink";
import { getJobs } from "@/lib/server/store";
import { outputDirAvailable, resolveOutputFile } from "@/lib/server/zip";

export const dynamic = "force-dynamic";

interface Row {
  file: MediaFile;
  promptId: string;
  timestamp: number;
  durationMs: number | null;
}

const key = (f: { subfolder: string; filename: string }) => `${f.subfolder}/${f.filename}`;

/**
 * GET /api/history?folder=wai&kind=image|video&limit=300&before=<Cursor>
 * Neueste zuerst, seitenweise: „next“ ist der Cursor für die nächste Seite (null = Ende). Ordner und
 * Bild/Video filtert der Server – sonst fielen ältere Ordner nach ein paar großen Batches aus der Liste.
 */
export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    const limit = Math.min(1000, Math.max(1, Number(q.get("limit") ?? q.get("max") ?? 300) || 300));
    const folder = (q.get("folder") ?? "").replace(/^\/+|\/+$/g, "");
    const kind = q.get("kind");
    const before = q.get("before");
    const server = serverMode();
    // Live-Verlauf von ComfyUI: im Server-Modus nur für noch nicht kopierte Dateien, im Pod-Modus die Quelle
    const max = server ? 500 : 5000;
    let rows: Row[] = [];

    // Live-Verlauf von ComfyUI. Im Server-Modus darf der Pod fehlen – dann zählt nur der Spiegel.
    try {
      const entries = (await getHistory(max)).filter((e) => e.files.length);
      rows = entries.flatMap((e) =>
        e.files.filter((f) => f.kind !== "audio").map((file) => ({ file, promptId: e.promptId, timestamp: e.timestamp, durationMs: e.durationMs })),
      );
    } catch (err) {
      if (!server) throw err;
    }

    const canCheck = await outputDirAvailable();
    if (server) {
      // Gespiegelte Dateien (auch von gelöschten/alten Pods) + Live-Einträge, die noch nicht kopiert sind
      const mirrored = await listMirrored();
      const deletedAt = await deletedMap();
      // Gleicher Job + gleiche Pod-Datei = schon gespiegelt. Nur nach Namen zu vergleichen würde neue
      // Bilder eines neuen Pods verstecken (er zählt wieder ab 00001).
      const podKey = (promptId: string, f: { subfolder: string; filename: string }) => `${promptId}|${key(f)}`;
      const have = new Set(mirrored.map((m) => podKey(m.promptId, { subfolder: m.subfolder, filename: m.podFilename ?? m.filename })));
      const live = rows.filter((r) => !have.has(podKey(r.promptId, r.file)) && !isDeleted(deletedAt, r.file, r.timestamp));
      rows = [
        ...mirrored.map((m) => ({ file: { filename: m.filename, subfolder: m.subfolder, type: m.type, kind: m.kind }, promptId: m.promptId, timestamp: m.timestamp, durationMs: m.durationMs })),
        ...live,
      ];
    } else if (canCheck) {
      // Pod-Modus: Gelöschte Dateien stehen weiter im ComfyUI-Verlauf → nur zeigen, was noch da ist
      const keep = await Promise.all(
        rows.map((r) => {
          if (r.file.type !== "output") return true;
          const abs = resolveOutputFile(r.file.subfolder, r.file.filename);
          return abs ? fs.access(abs).then(() => true, () => false) : true;
        }),
      );
      rows = rows.filter((_, i) => keep[i]);
    }

    rows = rows.filter(
      (r) => (!folder || r.file.subfolder === folder || r.file.subfolder.startsWith(folder + "/")) && (kind !== "image" && kind !== "video" ? true : r.file.kind === kind),
    );
    // feste Reihenfolge (Zeit, dann Pfad), damit der Cursor keine Datei doppelt oder gar nicht liefert
    const cursorOf = (r: Row) => `${r.timestamp}|${key(r.file)}`;
    const newerFirst = (a: Row, b: Row) => b.timestamp - a.timestamp || key(a.file).localeCompare(key(b.file));
    rows.sort(newerFirst);
    if (before) {
      // Cursor „Zeit|Pfad“ der letzten gelieferten Datei → alles, was danach kommt
      const cut = before.indexOf("|");
      const pivotTime = Number(before.slice(0, cut));
      const pivotKey = before.slice(cut + 1);
      rows = rows.filter((r) => r.timestamp < pivotTime || (r.timestamp === pivotTime && key(r.file).localeCompare(pivotKey) > 0));
    }
    const more = rows.length > limit;
    rows = rows.slice(0, limit);
    const jobs = await getJobs([...new Set(rows.map((r) => r.promptId))]);
    const items = rows.map((r) => ({
      ...r.file,
      promptId: r.promptId,
      timestamp: r.timestamp,
      durationMs: r.durationMs,
      folder: r.file.subfolder.split("/")[0] || "(ohne)",
      label: jobs[r.promptId]?.label ?? r.file.filename,
      generator: jobs[r.promptId]?.generator ?? null,
      seed: jobs[r.promptId]?.seed ?? null,
      hasSettings: !!jobs[r.promptId],
    }));
    return Response.json({ items, canDelete: canCheck, next: more && rows.length ? cursorOf(rows[rows.length - 1]) : null });
  } catch (err) {
    return errorResponse(err);
  }
}
