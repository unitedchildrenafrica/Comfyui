// Mehrere Pods im Server-Modus: welcher Pod macht Bilder, welcher Videos?
// Reine Logik (ohne Server-Zustand), damit sie sich gut testen lässt.

/** Was auf dem Pod installiert ist – kommt aus dem Setup-Befehl (setup.sh bilder | video | alles) */
export type PodKind = "bilder" | "video" | "alles";
/** Aufgabe in der App */
export type PodRole = "bild" | "video";

export interface PodInfo {
  /** stabile Kennung des Pods (Hostname); „legacy“ für alte Pods ohne Kennung */
  id: string;
  url: string;
  gpu?: string;
  kind: PodKind;
  /** von Hand festgelegte Rolle (Setup-Seite); null = automatisch */
  pin?: PodRole | null;
  registeredAt: number;
  lastSeen: number;
  /** Auto-Löschen nach Stunden ohne Job (aus dem letzten Lebenszeichen) */
  autoDelete?: AutoDelete | null;
}

/** Pod gilt als verbunden, wenn er sich in den letzten 3 Minuten gemeldet hat (Lebenszeichen jede Minute) */
export const POD_ONLINE_MS = 3 * 60_000;

export const isOnline = (p: PodInfo, now = Date.now()) => now - p.lastSeen < POD_ONLINE_MS;

export const POD_KINDS: PodKind[] = ["bilder", "video", "alles"];
export const toKind = (v: unknown): PodKind => (POD_KINDS.includes(v as PodKind) ? (v as PodKind) : "alles");

/**
 * Rollen verteilen (nur verbundene Pods, ältester zuerst):
 * - Video: festgelegter Video-Pod → Pod mit Setup „video“ → Pod mit „alles“ → irgendein Pod
 * - Bild:  festgelegter Bild-Pod → Pod mit Setup „bilder“ → anderer Pod mit „alles“ → der Video-Pod
 * Ist nur ein Pod da, macht er beides (wie früher).
 */
export function assignRoles(pods: PodInfo[], now = Date.now()): { bild: string | null; video: string | null } {
  const online = pods.filter((p) => isOnline(p, now)).sort((a, b) => a.registeredAt - b.registeredAt || a.id.localeCompare(b.id));
  const pick = (...tests: ((p: PodInfo) => boolean)[]) => {
    for (const t of tests) {
      const hit = online.find(t);
      if (hit) return hit;
    }
    return null;
  };
  const video = pick(
    (p) => p.pin === "video",
    (p) => p.kind === "video" && p.pin !== "bild",
    (p) => p.kind === "alles" && p.pin !== "bild",
    (p) => p.pin !== "bild",
    () => true,
  );
  const bild = pick(
    (p) => p.pin === "bild",
    (p) => p.kind === "bilder" && p.pin !== "video",
    (p) => p.kind === "alles" && p.pin !== "video" && p !== video,
    (p) => p === video,
    () => true,
  );
  return { bild: bild?.id ?? null, video: video?.id ?? null };
}

/**
 * Pods, auf die sich ein Batch einer Rolle verteilen lässt („auf beide Pods verteilen“): verbunden,
 * passend eingerichtet (ein reiner Bilder-Pod bekommt keine Videos und umgekehrt) und nicht von Hand
 * auf die andere Rolle festgelegt. Der Pod, der die Rolle ohnehin hat, steht vorn.
 */
export function spreadPods(pods: PodInfo[], role: PodRole, now = Date.now()): string[] {
  const main = assignRoles(pods, now)[role];
  const other: PodRole = role === "bild" ? "video" : "bild";
  const fits = (p: PodInfo) => p.kind === "alles" || p.kind === (role === "bild" ? "bilder" : "video");
  const ids = pods
    .filter((p) => isOnline(p, now) && (p.id === main || (fits(p) && p.pin !== other)))
    .sort((a, b) => Number(b.id === main) - Number(a.id === main) || a.registeredAt - b.registeredAt || a.id.localeCompare(b.id))
    .map((p) => p.id);
  return [...new Set(ids)];
}

/**
 * Nächster Pod für einen Job: der mit der kürzesten Schlange (schon wartende + in diesem Batch
 * zugeteilte Jobs). Bei Gleichstand der vordere in der Liste. null = keiner übrig.
 */
export function leastLoaded<T extends { load: number; queued: number; dead?: string }>(lanes: T[]): T | null {
  let best: T | null = null;
  for (const l of lanes) {
    if (l.dead) continue;
    if (!best || l.load + l.queued < best.load + best.queued) best = l;
  }
  return best;
}

/** Kennung aus der Anmeldung: nur harmlose Zeichen, sonst „legacy“ (alte Pods ohne Kennung) */
export function cleanPodId(v: unknown): string {
  return typeof v === "string" && /^[\w.-]{1,64}$/.test(v) ? v : "legacy";
}

/** Auto-Löschen des Pods (pod/idle-watch.mjs), kommt mit jedem Lebenszeichen */
export interface AutoDelete {
  enabled: boolean;
  /** wann gelöscht wird, wenn bis dahin kein Job kommt (ms) */
  at: number | null;
  limitMs: number | null;
  reason?: string;
}

export function cleanAutoDelete(v: unknown): AutoDelete | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null);
  const out: AutoDelete = { enabled: o.enabled === true, at: num(o.deadline), limitMs: num(o.limitMs) };
  if (typeof o.reason === "string" && o.reason) out.reason = o.reason.slice(0, 120);
  return out;
}

const dur = (ms: number) => {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

export function autoDeleteText(a: AutoDelete | null | undefined, now = Date.now()): string | null {
  if (!a) return null;
  if (!a.enabled) return `Auto-Löschen ist aus${a.reason ? ` (${a.reason})` : ""}.`;
  if (!a.at) return "Auto-Löschen ist an.";
  if (a.at <= now) return `Wird gerade automatisch gelöscht${a.limitMs ? ` (${dur(a.limitMs).replace(" 0 min", "")} ohne Job)` : ""}.`;
  return `Wird in ${dur(a.at - now)} automatisch gelöscht, wenn bis dahin nichts generiert wird.`;
}
