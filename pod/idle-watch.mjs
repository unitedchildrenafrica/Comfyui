// Auto-Löschen: Hat der Pod IDLE_DELETE_HOURS (Standard 3) lang nichts generiert, wird er über die
// Vast-API zerstört – kostet danach nichts mehr. Bilder/Videos liegen dann längst auf dem Server.
//
// „Nichts generiert“ heißt: ComfyUI-Warteschlange leer, kein Job fertig geworden, kein Setup und
// kein Modell-Download der App läuft. Jeder neue Job setzt die Uhr zurück.
// 15 Minuten vorher kommt eine Warnung (Discord, falls DISCORD_WEBHOOK_URL gesetzt).
//
// Vast legt in jeden Pod CONTAINER_ID und CONTAINER_API_KEY (darf nur diesen einen Pod starten,
// stoppen, löschen). Fehlen sie (z. B. RunPod), wird nichts gelöscht.
//
// Env: IDLE_DELETE_HOURS (0 = aus), COMFY_URL, APP_URL, POD_SECRET, DISCORD_WEBHOOK_URL,
//      IDLE_STATE_FILE (für das Lebenszeichen an den Server), LOG_DIR

import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const WARN_BEFORE_MS = 15 * 60_000;

/** Stunden aus der Umgebung: leer → 3, „0“/„aus“/Unsinn → aus (null) */
export function limitFromEnv(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return 3 * 3600_000;
  const h = Number(String(raw).trim().replace(",", "."));
  return Number.isFinite(h) && h > 0 ? h * 3600_000 : null;
}

/** Neueste Zeit (ms) aus einem /history-Eintrag – wann der letzte Job fertig wurde */
export function lastJobTime(history) {
  let t = 0;
  for (const entry of Object.values(history ?? {})) {
    for (const m of entry?.status?.messages ?? []) {
      const ts = Number(m?.[1]?.timestamp);
      if (Number.isFinite(ts) && ts > t) t = ts;
    }
  }
  return t || null;
}

/**
 * Ein Schritt des Wächters (reine Funktion, damit testbar).
 * state: { lastActive, warned }  obs: { busy: boolean, lastJobAt: number|null }
 * → { state, deadline, action: "none" | "warn" | "delete" }
 */
export function step(state, obs, now, limitMs) {
  let lastActive = state.lastActive;
  if (obs.busy) lastActive = now;
  // Job-Zeit vom Pod nur übernehmen, wenn sie plausibel ist (nicht in der Zukunft)
  if (obs.lastJobAt && obs.lastJobAt <= now && obs.lastJobAt > lastActive) lastActive = obs.lastJobAt;
  const deadline = lastActive + limitMs;
  // neue Aktivität → Warnung gilt nicht mehr
  let warned = lastActive > state.lastActive ? false : state.warned;
  let action = "none";
  if (now >= deadline) action = "delete";
  else if (!warned && now >= deadline - WARN_BEFORE_MS) {
    action = "warn";
    warned = true;
  }
  return { state: { lastActive, warned }, deadline, action };
}

// --- Ab hier: echter Betrieb auf dem Pod ------------------------------------------------

const env = process.env;
const COMFY = (env.COMFY_URL || "http://127.0.0.1:18188").replace(/\/$/, "");
const APP = (env.APP_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const STATE_FILE = env.IDLE_STATE_FILE || "/tmp/pod-frontend/idle.json";
// nur für Tests: andere Vast-Adresse, kürzerer Takt
const VAST_API = (env.VAST_API_URL || "https://console.vast.ai").replace(/\/$/, "");
const CHECK_MS = Math.max(1, Number(env.IDLE_CHECK_SECONDS) || 60) * 1000;

const log = (msg) => console.log(`[idle-watch] ${new Date().toISOString().slice(0, 19).replace("T", " ")} ${msg}`);

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function setupRunning() {
  try {
    const out = execFileSync("pgrep", ["-af", "setup\\.sh (bilder|video|alles)"], { encoding: "utf8" });
    return out.split("\n").some((l) => l.trim() && !l.includes("pgrep"));
  } catch {
    return false; // pgrep: nichts gefunden
  }
}

async function observe() {
  let busy = false;
  let lastJobAt = null;
  try {
    const q = await getJson(`${COMFY}/queue`);
    if ((q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0) > 0) busy = true;
  } catch {}
  try {
    lastJobAt = lastJobTime(await getJson(`${COMFY}/history?max_items=1`));
  } catch {}
  if (!busy && setupRunning()) busy = true;
  if (!busy) {
    try {
      const d = await getJson(`${APP}/api/models/downloads`, env.POD_SECRET ? { "x-pod-secret": env.POD_SECRET } : {});
      if ((d.downloads ?? []).some((j) => j.status === "running")) busy = true;
    } catch {}
  }
  return { busy, lastJobAt };
}

async function discord(text) {
  if (!env.DISCORD_WEBHOOK_URL) return;
  await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: text }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}

function writeState(data) {
  try {
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(data));
    renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
  } catch {}
}

async function destroyPod() {
  const res = await fetch(`${VAST_API}/api/v0/instances/${encodeURIComponent(env.CONTAINER_ID)}/`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${env.CONTAINER_API_KEY}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`Vast-API HTTP ${res.status} ${body.slice(0, 200)}`);
  return body.slice(0, 200);
}

const fmt = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

async function main() {
  const limitMs = limitFromEnv(env.IDLE_DELETE_HOURS);
  const name = env.POD_ID || env.HOSTNAME || "Pod";
  if (limitMs === null) {
    log("Auto-Löschen ist aus (IDLE_DELETE_HOURS=0).");
    writeState({ enabled: false });
    return;
  }
  if (!env.CONTAINER_ID || !env.CONTAINER_API_KEY) {
    log("Kein Vast-Pod (CONTAINER_ID/CONTAINER_API_KEY fehlen) – Auto-Löschen nicht möglich.");
    writeState({ enabled: false, reason: "kein Vast-Schlüssel" });
    return;
  }
  log(`Auto-Löschen aktiv: nach ${fmt(limitMs)} ohne Job (Vast-Instanz ${env.CONTAINER_ID}).`);
  let state = { lastActive: Date.now(), warned: false };
  let fails = 0;
  for (;;) {
    const now = Date.now();
    const r = step(state, await observe(), now, limitMs);
    state = r.state;
    writeState({ enabled: true, deadline: r.deadline, limitMs });
    if (r.action === "warn") {
      log(`Warnung: wird in ${fmt(r.deadline - now)} gelöscht.`);
      await discord(`⏳ ${name}: seit ${fmt(limitMs - WARN_BEFORE_MS)} kein Job – wird in ${fmt(r.deadline - now)} automatisch gelöscht. Einfach etwas generieren, dann bleibt er an.`);
    }
    if (r.action === "delete") {
      log(`Seit ${fmt(now - state.lastActive)} kein Job – lösche den Pod …`);
      try {
        const answer = await destroyPod();
        log(`Vast hat das Löschen bestätigt: ${answer}`);
        await discord(`🗑 ${name}: ${fmt(limitMs)} ohne Job – Pod wurde automatisch gelöscht.`);
        // Vast beendet den Container gleich; bis dahin nichts mehr tun
        await new Promise((r2) => setTimeout(r2, 10 * 60_000));
      } catch (err) {
        fails++;
        log(`Löschen fehlgeschlagen (${fails}×): ${err.message}`);
        if (fails === 3) await discord(`⚠️ ${name}: Auto-Löschen klappt nicht (${err.message}) – bitte von Hand in Vast löschen.`);
      }
    }
    await new Promise((r2) => setTimeout(r2, CHECK_MS));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
