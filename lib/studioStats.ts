// „KI Influencer“: Auswertung aus CSV-Exporten von Instagram, TikTok & Co. (reine Logik)
import { validDay } from "./studioPosts";

export interface StatRow {
  figureId: string;
  /** Link des Posts, sonst Tag + Titel – ein erneuter Import ersetzt dieselbe Zeile */
  key: string;
  day: string;
  title: string;
  url: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
}

/** CSV lesen; Trennzeichen ist das häufigste von , ; Tab in der Kopfzeile */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const head = text.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].map((c) => ({ c, n: head.split(c).length })).sort((a, b) => b.n - a.n)[0].c;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) endRow();
  return rows;
}

/** „1.234“, „1,234“, „12.3K“ → Zahl; Leeres und Striche zählen als 0 */
export function parseCount(v: string): number {
  const m = /^([\d.,\s]+)\s*([km])?$/i.exec(v.trim());
  if (!m) return 0;
  let n = m[1].replace(/\s/g, "");
  if (/^\d{1,3}([.,]\d{3})+$/.test(n) && !m[2]) n = n.replace(/[.,]/g, "");
  const factor = m[2] ? (m[2].toLowerCase() === "k" ? 1e3 : 1e6) : 1;
  return Math.round((Number(n.replace(",", ".")) || 0) * factor);
}

/** 2026-12-24, 12/24/2026 (USA, so exportiert Meta), 24/12/2026, 24.12.2026 → „2026-12-24“ */
export function parseDay(v: string): string {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v.trim());
  if (iso) return validDay(+iso[1], +iso[2], +iso[3]);
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(v.trim());
  if (de) return validDay(+de[3], +de[2], +de[1]);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v.trim());
  return us ? validDay(+us[3], +us[1], +us[2]) || validDay(+us[3], +us[2], +us[1]) : "";
}

// Spaltennamen in der Reihenfolge, in der sie gelten sollen (klein, ohne Leer- und Sonderzeichen)
const COLUMNS = {
  views: ["views", "videoviews", "totalviews", "plays", "aufrufe", "videoaufrufe", "wiedergaben", "impressions", "impressionen", "reach", "reichweite"],
  likes: ["likes", "totallikes", "gefälltmir", "gefälltmirangaben", "gefälltmals"],
  comments: ["comments", "totalcomments", "kommentare"],
  shares: ["shares", "totalshares", "geteilt", "geteilteinhalte", "geteiltmals"],
  saves: ["saves", "saved", "favorites", "gespeichert", "gespeicherteinhalte"],
  day: ["publishtime", "posttime", "date", "datum", "veröffentlichungszeit", "zeitpunktderveröffentlichung", "gepostetam"],
  title: ["description", "title", "caption", "videotitle", "beschreibung", "titel"],
  url: ["permalink", "videolink", "link", "url", "dauerlink"],
} as const;
type Column = keyof typeof COLUMNS;

/** CSV-Text → Zeilen einer Figur; wirft mit lesbarer Meldung, wenn die Datei nicht passt */
export function readStats(text: string, figureId: string): { rows: StatRow[]; skipped: number; viewsColumn: string } {
  const [head, ...body] = parseCsv(text);
  if (!head || !body.length) throw new Error("Die Datei ist leer");
  const names = head.map((h) => h.toLowerCase().replace(/[^\p{L}]/gu, ""));
  const at = (c: Column) => COLUMNS[c].map((n) => names.indexOf(n)).find((i) => i >= 0) ?? -1;
  const col = Object.fromEntries((Object.keys(COLUMNS) as Column[]).map((c) => [c, at(c)])) as Record<Column, number>;
  if (col.views < 0) throw new Error(`Keine Spalte mit Aufrufen gefunden. Gelesen: ${head.map((h) => h.trim()).filter(Boolean).slice(0, 12).join(", ")}`);
  const rows: StatRow[] = [];
  let skipped = 0;
  for (const r of body) {
    const get = (c: Column) => (col[c] >= 0 ? (r[col[c]] ?? "").trim() : "");
    const day = parseDay(get("day"));
    const title = get("title").replace(/\s+/g, " ").slice(0, 200);
    const url = /^https?:\/\//i.test(get("url")) ? get("url").slice(0, 500) : "";
    // Summenzeilen u. Ä.: ohne Link, Tag und Titel ist es kein Post
    if (!url && !day && !title) {
      skipped++;
      continue;
    }
    rows.push({ figureId, key: url || `${day}|${title}`, day, title, url, views: parseCount(get("views")), likes: parseCount(get("likes")), comments: parseCount(get("comments")), shares: parseCount(get("shares")), saves: parseCount(get("saves")) });
  }
  return { rows, skipped, viewsColumn: head[col.views].trim() };
}

export function mergeStats(old: StatRow[], fresh: StatRow[]): StatRow[] {
  const id = (r: StatRow) => `${r.figureId}|${r.key}`;
  return [...new Map([...old, ...fresh].map((r) => [id(r), r])).values()];
}

export const interactions = (r: StatRow) => r.likes + r.comments + r.shares + r.saves;

export function summarize(rows: StatRow[]) {
  const views = rows.reduce((s, r) => s + r.views, 0);
  const total = rows.reduce((s, r) => s + interactions(r), 0);
  return { posts: rows.length, views, interactions: total, rate: views ? total / views : 0, top: [...rows].sort((a, b) => b.views - a.views).slice(0, 5) };
}
