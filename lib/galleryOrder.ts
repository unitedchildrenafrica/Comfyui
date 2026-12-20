// Reihenfolge der Galerie: neueste zuerst – aber ein Batch bleibt zusammen und in der Reihenfolge
// seiner Blöcke. Läuft ein Batch auf zwei Pods, werden die Bilder nicht in Block-Reihenfolge fertig
// (ein Pod ist schneller); nach Zeit sortiert stünden sie durcheinander.

export interface BatchPos {
  /** Batch, zu dem der Job gehört */
  id: string;
  /** Platz des Jobs im Batch (0 = erster Block) */
  pos: number;
}

/**
 * Sortiert die Zeilen: Ein Batch steht als Block dort, wo sein jüngstes Bild nach Zeit stünde, und
 * darin wie von einem einzigen Pod erzeugt – letzter Block oben, erster unten. Alles ohne Batch
 * bleibt nach Zeit sortiert. Gleichstand → nach Pfad, damit die Reihenfolge fest ist (Seiten-Cursor).
 */
export function orderGallery<T extends { timestamp: number }>(rows: T[], keyOf: (r: T) => string, batchOf: (r: T) => BatchPos | undefined): T[] {
  const anchor = new Map<string, number>();
  for (const r of rows) {
    const b = batchOf(r);
    if (b) anchor.set(b.id, Math.max(anchor.get(b.id) ?? -Infinity, r.timestamp));
  }
  const info = new Map<T, { at: number; group: string; pos: number; key: string }>();
  for (const r of rows) {
    const b = batchOf(r);
    info.set(r, { at: b ? anchor.get(b.id)! : r.timestamp, group: b?.id ?? "", pos: b?.pos ?? 0, key: keyOf(r) });
  }
  return rows.sort((x, y) => {
    const a = info.get(x)!;
    const b = info.get(y)!;
    return b.at - a.at || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) || b.pos - a.pos || a.key.localeCompare(b.key);
  });
}

/** Cursor der letzten gelieferten Zeile: „Zeit|Pfad“ */
export const galleryCursor = (timestamp: number, key: string) => `${timestamp}|${key}`;

/**
 * Alles nach der Zeile des Cursors (rows ist schon sortiert). Gibt es die Zeile nicht mehr
 * (inzwischen gelöscht), geht es nach der Zeit weiter.
 */
export function afterCursor<T extends { timestamp: number }>(rows: T[], cursor: string, keyOf: (r: T) => string): T[] {
  const cut = cursor.indexOf("|");
  const pivotTime = Number(cursor.slice(0, cut));
  const pivotKey = cursor.slice(cut + 1);
  const at = rows.findIndex((r) => keyOf(r) === pivotKey);
  if (at >= 0) return rows.slice(at + 1);
  return rows.filter((r) => r.timestamp < pivotTime || (r.timestamp === pivotTime && keyOf(r).localeCompare(pivotKey) > 0));
}
