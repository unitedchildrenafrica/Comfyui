import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { dayKey, safeTimeZone } from "@/lib/days";
import { isHdFolder } from "@/lib/hd";
import { isStudioFolder } from "@/lib/studio";
import { type MediaFile, getHistory } from "@/lib/server/history";
import { errorResponse } from "@/lib/server/http";
import { deletedMap, isDeleted, listMirrored } from "@/lib/server/mirror";
import { serverMode } from "@/lib/server/podLink";
import { batchPositions, getJobs } from "@/lib/server/store";
import { afterCursor, galleryCursor, orderGallery } from "@/lib/galleryOrder";
import { exportPrompts } from "@/lib/promptExport";
import { cutExportFiles } from "@/lib/server/cuts";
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
 * GET /api/history?folder=wai&kind=image|video&day=2026-12-09&tz=Europe/Berlin&limit=300&before=<Cursor>&nohd=1
 * studio=1: nur Dateien des getrennten Bereichs „KI Influencer“ – ohne den Schalter kommen sie nie mit.
 * Neueste zuerst (ein Batch bleibt zusammen, in der Reihenfolge seiner Blöcke), seitenweise: „next“ ist der Cursor für die nächste Seite (null = Ende). Ordner und
 * Bild/Video filtert der Server – sonst fielen ältere Ordner nach ein paar großen Batches aus der Liste.
 * „days“: alle Tage (in der Zeitzone tz) mit Anzahl, nach Ordner/Art gefiltert, aber vor dem Tag-Filter.
 *
 * Mit prompts=1 statt der Liste: die Prompts all dieser Bilder als ein Text im Batch-Format
 * → { text, count, files, duplicates, missing } (ohne Seiten; älteste zuerst, ein Batch ab Block 1).
 * Zusätzlich download=1: derselbe Text als Datei.
 */
export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams;
    const limit = Math.min(1000, Math.max(1, Number(q.get("limit") ?? q.get("max") ?? 300) || 300));
    const folder = (q.get("folder") ?? "").replace(/^\/+|\/+$/g, "");
    const kind = q.get("kind");
    // nohd=1: HD-Fassungen („hd/…“) ausblenden – sie haben in der Galerie einen eigenen Bereich
    const noHd = q.get("nohd") === "1" && !isHdFolder(folder);
    const before = q.get("before");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q.get("day") ?? "") ? q.get("day")! : "";
    const tz = safeTimeZone(q.get("tz"));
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

    // Pod-Modus: fertige Schnitte stehen nicht im ComfyUI-Verlauf (im Server-Modus sind sie im Spiegel-Index)
    if (!server) {
      for (const f of await cutExportFiles().catch(() => [])) {
        rows.push({ file: { filename: f.filename, subfolder: f.subfolder, type: "output", kind: "video" }, promptId: f.promptId, timestamp: f.timestamp, durationMs: null });
      }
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

    // „KI Influencer“ ist strikt getrennt: dort nur dessen Dateien (studio=1), überall sonst nie
    const studio = q.get("studio") === "1";
    rows = rows.filter((r) => isStudioFolder(r.file.subfolder) === studio);
    if (noHd) rows = rows.filter((r) => !isHdFolder(r.file.subfolder));
    rows = rows.filter(
      (r) => (!folder || r.file.subfolder === folder || r.file.subfolder.startsWith(folder + "/")) && (kind !== "image" && kind !== "video" ? true : r.file.kind === kind),
    );
    const counts = new Map<string, number>();
    const dayOf = new Map<Row, string>();
    for (const r of rows) {
      const d = dayKey(r.timestamp, tz);
      dayOf.set(r, d);
      if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const days = [...counts].sort((a, b) => b[0].localeCompare(a[0])).map(([d, count]) => ({ day: d, count }));
    if (day) rows = rows.filter((r) => dayOf.get(r) === day);
    // Neueste zuerst; ein Batch bleibt zusammen und in Block-Reihenfolge, auch wenn zwei Pods ihn
    // durcheinander fertig gemacht haben. Feste Reihenfolge, damit der Cursor nichts doppelt liefert.
    const batches = await batchPositions();
    orderGallery(rows, (r) => key(r.file), (r) => batches.get(r.promptId));
    if (q.get("prompts") === "1") {
      const ids = [...new Set(rows.map((r) => r.promptId))].reverse();
      const jobs = await getJobs(ids);
      const result = exportPrompts(ids.map((id) => jobs[id]));
      if (q.get("download") === "1") {
        const name = ["prompts", folder.replace(/[^A-Za-z0-9_.-]+/g, "_"), day].filter(Boolean).join("_");
        return new Response(`${result.text}\n`, { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${name}.txt"`, "cache-control": "no-store" } });
      }
      return Response.json({ ...result, files: rows.length });
    }
    if (before) rows = afterCursor(rows, before, (r) => key(r.file));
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
      // Alte Wan-Clips: das Formular dazu gibt es nicht mehr
      hasSettings: !!jobs[r.promptId] && jobs[r.promptId]!.generator !== "wan",
    }));
    return Response.json({ items, days, canDelete: canCheck, next: more && rows.length ? galleryCursor(rows[rows.length - 1].timestamp, key(rows[rows.length - 1].file)) : null });
  } catch (err) {
    return errorResponse(err);
  }
}
