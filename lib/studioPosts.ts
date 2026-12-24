// „KI Influencer“: Posts und Kalender (reine Logik). Gepostet wird nie automatisch – die App
// bereitet Caption, Termin und ZIP vor, hochladen macht der Nutzer selbst.
import { type StudioFile, cleanPromptId, studioSlug } from "./studio";

export interface Post {
  id: string;
  figureId: string;
  file: StudioFile;
  caption: string;
  hashtags: string;
  /** „2026-12-26“ oder leer = ohne Termin */
  day: string;
  /** „18:30“ oder leer */
  time: string;
  /** vom Nutzer als gepostet abgehakt */
  done: boolean;
  createdAt: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Gibt es diesen Tag wirklich? (31. Februar → leer) */
export function validDay(y: number, m: number, d: number): string {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : "";
}

export function cleanPost(input: Partial<Post>): Post {
  const promptId = cleanPromptId(input.file?.promptId);
  const file: StudioFile = { filename: str(input.file?.filename, 300), subfolder: str(input.file?.subfolder, 300), ...(promptId ? { promptId } : {}) };
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(input.day, 10));
  const time = str(input.time, 5);
  return {
    id: str(input.id, 40),
    figureId: file.subfolder.split("/")[1] ?? "",
    file,
    caption: str(input.caption, 2200),
    hashtags: str(input.hashtags, 300),
    day: day ? validDay(+day[1], +day[2], +day[3]) : "",
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : "",
    done: input.done === true,
    createdAt: Number(input.createdAt) || 0,
  };
}

/** Erst mit Termin (früheste zuerst), dann ohne */
export const byDate = (a: Post, b: Post) => (a.day || "9999").localeCompare(b.day || "9999") || (a.time || "99").localeCompare(b.time || "99") || a.createdAt - b.createdAt;

export function postFolderName(p: Post): string {
  const when = p.day ? [p.day, p.time.replace(":", "")].filter(Boolean).join("_") : "ohne-termin";
  return `${when}_${p.figureId}_${studioSlug(p.file.filename.replace(/\.[^.]+$/, "")) || "reel"}`;
}

/** Wochen eines Monats („2026-12“), Montag zuerst, fremde Tage = null */
export function monthWeeks(month: string): (string | null)[][] {
  const [y, m] = month.split("-").map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${pad(i + 1)}`)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`;
}
