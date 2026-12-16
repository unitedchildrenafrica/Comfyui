"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorBox, ProgressBar, Segmented, Select, WarnBox } from "@/components/ui";
import { api, loadLocal, saveLocal, viewUrl } from "@/lib/client";
import { type Cut, type CutClip, type CutExport, cleanTrim, clipSeconds, cutSeconds, formatClock, isTrimmed } from "@/lib/cut";
import { HdDialog } from "../galerie/HdDialog";

interface Task {
  cutId: string;
  hd: boolean;
  phase: "queued" | "waiting" | "preparing" | "encoding" | "joining" | "done" | "error" | "cancelled";
  progress: number;
  message: string;
  error?: string;
  export?: CutExport;
}
type HdLite = { state: "ready" | "pending" | "missing" | "original"; reason?: string };
interface Status {
  task: Task | null;
  exports: CutExport[];
  keys?: string[];
  hd?: HdLite[];
  queueOk?: boolean;
}
interface VideoItem {
  filename: string;
  subfolder: string;
  type: string;
  kind: "image" | "video";
  promptId: string;
  timestamp: number;
  label: string;
}

const LAST_KEY = "pf.cut.last";
const active = (t: Task | null) => !!t && !["done", "error", "cancelled"].includes(t.phase);
const newKey = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const seconds = (v: number) => `${Math.round(v * 10) / 10}`.replace(".", ",");
const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2).replace(".", ",")} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

/**
 * Schnitt: Clips aus der Galerie in eine Reihenfolge legen, vorne/hinten kürzen, ansehen und zu einem
 * Video zusammensetzen lassen – normal oder aus den HD-Fassungen („In HD“).
 */
export default function SchnittPage() {
  const [cuts, setCuts] = useState<Cut[] | null>(null);
  const [ffmpeg, setFfmpeg] = useState(true);
  const [id, setId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [clips, setClips] = useState<CutClip[]>([]);
  const [exports, setExports] = useState<CutExport[]>([]);
  const [task, setTask] = useState<Task | null>(null);
  const [hd, setHd] = useState<Record<string, HdLite>>({});
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [preview, setPreview] = useState(false);
  const [hdAsk, setHdAsk] = useState<string[] | null>(null);
  const [openExport, setOpenExport] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Aktueller Stand für Speichern und Ziehen (Ereignisse kommen schneller als das nächste Rendern)
  const idRef = useRef<string | null>(null);
  const nameRef = useRef("");
  const clipsRef = useRef<CutClip[]>([]);
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const rows = useRef(new Map<string, HTMLDivElement>());

  const refreshStatus = useCallback(async (withHd: boolean) => {
    const cutId = idRef.current;
    if (!cutId) return null;
    try {
      const s = await api<Status>(`/api/cuts/status?id=${encodeURIComponent(cutId)}${withHd ? "&hd=1" : ""}`);
      if (idRef.current !== cutId) return null;
      setTask(s.task);
      setExports(s.exports);
      if (s.hd && s.keys) setHd(Object.fromEntries(s.keys.map((k, i) => [k, s.hd![i]])));
      return s;
    } catch {
      return null;
    }
  }, []);

  const flush = useCallback(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const cutId = idRef.current;
    if (!dirty.current || !cutId) return saving.current;
    dirty.current = false;
    setSaveState("saving");
    const body = { id: cutId, name: nameRef.current, clips: clipsRef.current };
    saving.current = saving.current
      .then(() => api<{ cut: Cut }>("/api/cuts", { method: "POST", json: body }))
      .then(({ cut }) => {
        // Der Server trägt die Längen der Clips nach
        const len = new Map(cut.clips.map((c) => [c.key, c.duration ?? null]));
        if (idRef.current === cutId) {
          clipsRef.current = clipsRef.current.map((c) => (c.duration || !len.get(c.key) ? c : { ...c, duration: len.get(c.key) }));
          setClips(clipsRef.current);
          setSaveState(dirty.current ? "dirty" : "saved");
        }
        setCuts((list) => (list ?? []).map((c) => (c.id === cut.id ? { ...c, name: cut.name, clips: cut.clips, updatedAt: cut.updatedAt } : c)));
        setError(null);
      })
      .catch((err) => {
        dirty.current = true;
        setSaveState("error");
        setError(`Speichern fehlgeschlagen: ${errText(err)}`);
      });
    await saving.current;
    if (idRef.current === cutId) refreshStatus(true);
  }, [refreshStatus]);

  const changed = useCallback(() => {
    dirty.current = true;
    setSaveState("dirty");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 700);
  }, [flush]);

  const setClipsNow = useCallback(
    (next: CutClip[]) => {
      clipsRef.current = next;
      setClips(next);
      changed();
    },
    [changed],
  );

  const openCut = useCallback(
    (cut: Cut | null, tasks: Record<string, Task> = {}) => {
      idRef.current = cut?.id ?? null;
      nameRef.current = cut?.name ?? "";
      clipsRef.current = cut?.clips ?? [];
      dirty.current = false;
      setId(cut?.id ?? null);
      setName(cut?.name ?? "");
      setClips(cut?.clips ?? []);
      setExports(cut?.exports ?? []);
      setTask(cut ? (tasks[cut.id] ?? null) : null);
      setHd({});
      setEditKey(null);
      setSaveState("saved");
      setNotice(null);
      if (cut) {
        saveLocal(LAST_KEY, { id: cut.id });
        refreshStatus(true);
      }
    },
    [refreshStatus],
  );

  const load = useCallback(
    async (wanted?: string | null) => {
      try {
        const r = await api<{ cuts: Cut[]; tasks: Record<string, Task>; ffmpeg: boolean }>("/api/cuts");
        setCuts(r.cuts);
        setFfmpeg(r.ffmpeg);
        const pick = r.cuts.find((c) => c.id === wanted) ?? r.cuts.find((c) => c.id === loadLocal<{ id: string | null }>(LAST_KEY, { id: null }).id) ?? r.cuts[0] ?? null;
        openCut(pick, r.tasks);
        setError(null);
      } catch (err) {
        setError(errText(err));
      }
    },
    [openCut],
  );

  useEffect(() => {
    load(new URLSearchParams(window.location.search).get("id"));
    // Seite verlassen: offene Änderungen noch speichern
    return () => void flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Laufender Export: Stand nachfragen, bis er fertig ist
  const running = active(task);
  const waiting = task?.phase === "waiting";
  useEffect(() => {
    if (!running) return;
    let n = 0;
    // beim Warten auf den Pod auch den Stand der HD-Fassungen mitholen (jede zweite Abfrage)
    if (waiting) refreshStatus(true);
    const t = setInterval(() => refreshStatus(waiting && ++n % 2 === 0), waiting ? 3000 : 1200);
    return () => clearInterval(t);
  }, [running, waiting, refreshStatus]);
  const phase = task?.phase;
  useEffect(() => {
    if (phase === "done" || phase === "error") refreshStatus(true);
  }, [phase, refreshStatus]);

  // --- Schnitte verwalten ---------------------------------------------------------------
  async function switchTo(nextId: string) {
    await flush();
    openCut((cuts ?? []).find((c) => c.id === nextId) ?? null, task && id ? { [id]: task } : {});
    // frischen Stand holen (Exporte, laufende Aufgaben)
    load(nextId);
  }

  async function createCut() {
    const wanted = window.prompt("Name des neuen Schnitts", `Schnitt ${(cuts?.length ?? 0) + 1}`);
    if (wanted === null) return;
    try {
      await flush();
      const { cut } = await api<{ cut: Cut }>("/api/cuts", { method: "POST", json: { name: wanted, clips: [] } });
      setCuts((list) => [cut, ...(list ?? [])]);
      openCut(cut);
    } catch (err) {
      setError(errText(err));
    }
  }

  function renameCut() {
    const wanted = window.prompt("Name des Schnitts", name);
    if (wanted === null || !wanted.trim()) return;
    nameRef.current = wanted.trim().slice(0, 80);
    setName(nameRef.current);
    changed();
  }

  async function removeCut() {
    if (!id || !window.confirm(`Schnitt „${name}“ löschen? Fertige Videos bleiben in der Galerie.`)) return;
    try {
      dirty.current = false;
      await api(`/api/cuts?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await load(null);
    } catch (err) {
      setError(errText(err));
    }
  }

  // --- Clips ---------------------------------------------------------------------------
  const patchClip = (key: string, patch: Partial<CutClip>) => setClipsNow(clipsRef.current.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const trimClip = (c: CutClip, start: number, end: number | null) => patchClip(c.key, cleanTrim(start, end, c.duration));
  const moveClip = (from: number, to: number) => {
    const list = [...clipsRef.current];
    if (to < 0 || to >= list.length || from === to) return;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    setClipsNow(list);
  };

  // Ziehen am Griff (Maus und Finger): Die Zeile wandert sofort mit
  function startDrag(e: React.PointerEvent, key: string) {
    e.preventDefault();
    setEditKey(null);
    setDragKey(key);
    const move = (ev: PointerEvent) => {
      const list = clipsRef.current;
      const from = list.findIndex((c) => c.key === key);
      if (from < 0) return;
      let to = from;
      for (let i = 0; i < list.length; i++) {
        const r = rows.current.get(list[i].key)?.getBoundingClientRect();
        if (!r) continue;
        if ((i === 0 && ev.clientY < r.top) || (ev.clientY >= r.top && ev.clientY <= r.bottom) || (i === list.length - 1 && ev.clientY > r.bottom)) {
          to = i;
          break;
        }
      }
      if (to !== from) moveClip(from, to);
      if (ev.clientY < 90) window.scrollBy(0, -16);
      else if (ev.clientY > window.innerHeight - 170) window.scrollBy(0, 16);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      setDragKey(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  function addItems(items: VideoItem[]) {
    setPicker(false);
    if (!items.length) return;
    setClipsNow([...clipsRef.current, ...items.map((it) => ({ key: newKey(), promptId: it.promptId, filename: it.filename, subfolder: it.subfolder, label: it.label, start: 0, end: null, duration: null }))]);
  }

  // --- Export --------------------------------------------------------------------------
  async function start(opts: { hd?: boolean; wait?: boolean }) {
    const r = await api<{ task: Task }>("/api/cuts/export", { method: "POST", json: { id: idRef.current, ...opts } });
    setTask(r.task);
  }

  async function exportCut(asHd: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await flush();
      if (dirty.current) return;
      if (!asHd) return await start({});
      const s = await refreshStatus(true);
      if (!s?.hd) throw new Error("Der Stand der HD-Fassungen ließ sich nicht abfragen");
      const missing = [...new Set(clipsRef.current.filter((_, i) => s.hd![i]?.state === "missing").map((c) => c.promptId))];
      // Fehlende HD-Fassungen erst erstellen lassen (Dialog wie in der Galerie), dann wartet der Server darauf
      if (missing.length) return setHdAsk(missing);
      await start({ hd: true, wait: true });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    try {
      await api(`/api/cuts/export?id=${encodeURIComponent(id ?? "")}`, { method: "DELETE" });
      refreshStatus(false);
    } catch (err) {
      setError(errText(err));
    }
  }

  const total = useMemo(() => cutSeconds(clips), [clips]);
  const hdCount = useMemo(() => {
    const n = { ready: 0, pending: 0, missing: 0, original: 0, known: 0 };
    for (const c of clips) {
      const s = hd[c.key]?.state;
      if (s) {
        n[s]++;
        n.known++;
      }
    }
    return n;
  }, [clips, hd]);
  const originalReasons = useMemo(() => [...new Set(clips.map((c) => hd[c.key]).filter((s) => s?.state === "original").map((s) => s!.reason ?? ""))].filter(Boolean), [clips, hd]);

  return (
    <main className="page">
      <div className="flex items-center justify-between px-1">
        <h1 className="text-lg font-semibold">✂️ Schnitt</h1>
        <Link href="/galerie" className="text-sm text-accent underline">
          Zur Galerie
        </Link>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}
      {!ffmpeg && <WarnBox>ffmpeg fehlt auf diesem Rechner – ohne geht Ansehen und Sortieren, aber kein Export. Auf dem Server einmal „bash /root/setup-server.sh“ ausführen, das installiert es mit.</WarnBox>}

      {cuts && !cuts.length && (
        <div className="card space-y-3 p-4">
          <p className="text-sm text-soft">Hier legst du deine Clips in die gewünschte Reihenfolge, kürzt sie vorne und hinten und lässt daraus ein fertiges Video bauen – auf Wunsch gleich in HD.</p>
          <button type="button" className="btn btn-primary w-full" onClick={createCut}>
            Ersten Schnitt anlegen
          </button>
        </div>
      )}

      {cuts && cuts.length > 0 && (
        <div className="card space-y-2 p-3">
          <Select value={id ?? ""} onChange={switchTo} options={cuts.map((c) => ({ value: c.id, label: c.id === id ? name : c.name }))} />
          <div className="flex gap-2">
            <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" onClick={createCut}>
              + Neu
            </button>
            <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" onClick={renameCut} disabled={!id}>
              Umbenennen
            </button>
            <button type="button" className="btn btn-danger min-h-10 flex-1 px-2 text-sm" onClick={removeCut} disabled={!id || running}>
              Löschen
            </button>
          </div>
        </div>
      )}

      {id && (
        <>
          <div className="flex items-center justify-between gap-2 px-1 text-sm">
            <span className="text-soft" data-testid="cut-summary">
              {clips.length} {clips.length === 1 ? "Clip" : "Clips"} · {formatClock(total.seconds)}
              {total.unknown ? " + ?" : ""}
            </span>
            <span className={`text-xs ${saveState === "error" ? "text-red-300" : "text-muted"}`} data-testid="save-state">
              {saveState === "saved" ? "gespeichert" : saveState === "saving" ? "speichert …" : saveState === "dirty" ? "geändert" : "nicht gespeichert"}
            </span>
          </div>

          <div className="space-y-1.5">
            {clips.map((c, i) => {
              const len = clipSeconds(c);
              const state = hd[c.key];
              return (
                <div
                  key={c.key}
                  ref={(el) => {
                    if (el) rows.current.set(c.key, el);
                    else rows.current.delete(c.key);
                  }}
                  data-testid="cut-clip"
                  className={`card overflow-hidden ${dragKey === c.key ? "border-accent opacity-80" : ""}`}
                >
                  <div className="flex items-center gap-2 p-1.5">
                    <button type="button" className="flex h-11 w-8 shrink-0 cursor-grab touch-none select-none items-center justify-center text-xl text-muted" style={{ WebkitTouchCallout: "none" }} onPointerDown={(e) => startDrag(e, c.key)} aria-label={`Clip ${i + 1} verschieben`}>
                      ⠿
                    </button>
                    <span className="relative block h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-bg">
                      <video
                        src={viewUrl(c) + `#t=${Math.max(0.1, c.start)}`}
                        muted
                        playsInline
                        preload="metadata"
                        className="h-full w-full object-cover"
                        onLoadedMetadata={(e) => {
                          const d = e.currentTarget.duration;
                          if (!c.duration && Number.isFinite(d) && d > 0) patchClip(c.key, { duration: Math.round(d * 1000) / 1000 });
                        }}
                      />
                      <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[10px] leading-4">{i + 1}</span>
                    </span>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditKey(editKey === c.key ? null : c.key)}>
                      <span className="block truncate text-sm font-medium">{c.label}</span>
                      <span className="block truncate text-xs text-muted">
                        {len === null ? "Länge unbekannt" : `${seconds(len)} s`}
                        {isTrimmed(c) ? ` · gekürzt (${seconds(c.start)}–${c.end === null ? "Ende" : seconds(c.end)} s)` : ""}
                        {state?.state === "ready" ? " · HD ✓" : state?.state === "pending" ? " · HD ⏳" : state?.state === "original" ? " · kein HD" : ""}
                      </span>
                    </button>
                    <button type="button" className={`btn min-h-10 px-2.5 text-sm ${editKey === c.key ? "btn-primary" : "btn-ghost"}`} onClick={() => setEditKey(editKey === c.key ? null : c.key)} aria-label={`Clip ${i + 1} kürzen`}>
                      ✂
                    </button>
                    <button type="button" className="btn btn-ghost min-h-10 px-2.5 text-sm" onClick={() => setClipsNow(clipsRef.current.filter((x) => x.key !== c.key))} aria-label={`Clip ${i + 1} entfernen`}>
                      ✕
                    </button>
                  </div>
                  {editKey === c.key && <TrimEditor clip={c} index={i} count={clips.length} onTrim={(s, e) => trimClip(c, s, e)} onMove={(d) => moveClip(i, i + d)} onCopy={() => setClipsNow([...clipsRef.current.slice(0, i + 1), { ...c, key: newKey() }, ...clipsRef.current.slice(i + 1)])} reason={state?.state === "original" ? state.reason : undefined} />}
                </div>
              );
            })}
          </div>
          {!clips.length && <p className="px-1 text-sm text-muted">Noch keine Clips. Unten „Clips hinzufügen“ – oder in der Galerie unter „Verwalten“ Videos auswählen und ✂️ tippen.</p>}

          <div className="flex gap-2">
            <button type="button" className="btn btn-ghost flex-1" onClick={() => setPicker(true)}>
              + Clips hinzufügen
            </button>
            <button type="button" className="btn btn-ghost flex-1" disabled={!clips.length} onClick={() => setPreview(true)}>
              ▶ Vorschau
            </button>
          </div>

          {hdCount.known > 0 && clips.length > 0 && (
            <p className="px-1 text-xs text-muted" data-testid="hd-summary">
              HD-Fassungen: {hdCount.ready} von {clips.length - hdCount.original} fertig
              {hdCount.pending ? `, ${hdCount.pending} in Arbeit` : ""}
              {hdCount.missing ? `, ${hdCount.missing} ${hdCount.missing === 1 ? "fehlt (wird" : "fehlen (werden"} bei „In HD“ erstellt)` : ""}
              {hdCount.original ? ` · ${hdCount.original} ${hdCount.original === 1 ? "Clip bleibt" : "Clips bleiben"} im HD-Schnitt das Original und ${hdCount.original === 1 ? "wird" : "werden"} nur vergrößert (${originalReasons.slice(0, 2).join("; ")})` : ""}
            </p>
          )}
          {notice && <p className="px-1 text-sm text-soft">{notice}</p>}

          {task && (
            <div className="card space-y-2 p-3" data-testid="cut-task">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{task.hd ? "HD-Schnitt" : "Schnitt"}</span>
                {running && (
                  <button type="button" className="text-sm text-accent underline" onClick={cancel}>
                    Abbrechen
                  </button>
                )}
              </div>
              {running && <ProgressBar value={Math.round(task.progress * 100)} max={100} />}
              {task.phase === "error" ? <ErrorBox>{task.error}</ErrorBox> : <p className="text-sm text-soft">{task.phase === "done" ? `Fertig: ${task.export?.filename ?? ""}` : task.message}</p>}
              {waiting && <p className="text-xs text-muted">Die HD-Fassungen rechnet der Pod (Fortschritt unter Queue). Sobald alle da sind, setzt der Server den Schnitt von selbst zusammen – du kannst die Seite schließen.</p>}
            </div>
          )}

          {exports.length > 0 && (
            <div className="card divide-y divide-line">
              <p className="px-3 py-2 text-sm font-semibold">Fertige Videos</p>
              {exports.map((e) => {
                const k = `${e.subfolder}/${e.filename}`;
                return (
                  <div key={k} className="space-y-2 px-3 py-2" data-testid="cut-export">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">
                          {e.hd && <span className="mr-1 rounded bg-accent px-1 text-xs font-semibold text-white">HD</span>}
                          {e.filename}
                        </p>
                        <p className="text-xs text-muted">
                          {formatClock(e.seconds)} · {e.width}×{e.height} · {megabytes(e.bytes)} · {e.clips} Clips · {new Date(e.createdAt).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                        </p>
                      </div>
                      <button type="button" className="btn btn-ghost min-h-10 px-3" onClick={() => setOpenExport(openExport === k ? null : k)} aria-label="Ansehen">
                        ▶
                      </button>
                      <a className="btn btn-ghost min-h-10 px-3" href={viewUrl(e, { download: "1" })} aria-label="Herunterladen">
                        ⬇
                      </a>
                    </div>
                    {openExport === k && <video src={viewUrl(e)} controls playsInline className="w-full rounded-lg bg-black" />}
                  </div>
                );
              })}
              <p className="px-3 py-2 text-xs text-muted">Die Videos liegen auch in der Galerie: normale im Ordner „schnitt“, HD-Schnitte unter „HD“.</p>
            </div>
          )}

          <div className="sticky-action">
            <div className="card flex items-center gap-2 p-2 shadow-lg shadow-black/40">
              <button type="button" className="btn btn-primary min-h-12 flex-1" disabled={!clips.length || running || busy || !ffmpeg} onClick={() => exportCut(false)}>
                Exportieren
              </button>
              <button type="button" className="btn btn-ghost min-h-12 flex-1 font-semibold" disabled={!clips.length || running || busy || !ffmpeg} onClick={() => exportCut(true)}>
                In HD
              </button>
            </div>
          </div>
        </>
      )}

      {picker && <ClipPicker onClose={() => setPicker(false)} onAdd={addItems} />}
      {preview && <Preview clips={clips} onClose={() => setPreview(false)} />}
      {hdAsk && (
        <HdDialog
          promptIds={hdAsk}
          onClose={() => setHdAsk(null)}
          onDone={async (r) => {
            setHdAsk(null);
            const n = r.promptIds.length;
            if (r.failed.length) {
              // Nicht alle eingereiht → nicht warten (es käme nie alles an). Die eingereihten laufen trotzdem.
              setNotice(`${n} ${n === 1 ? "Clip" : "Clips"} in HD eingereiht, ${r.failed.length} nicht: ${r.failed[0].name} – ${r.failed[0].error}. Ursache beheben und noch einmal „In HD“ tippen – es werden nur die fehlenden eingereiht.`);
              refreshStatus(true);
              return;
            }
            try {
              await start({ hd: true, wait: true });
              setNotice(`${n} ${n === 1 ? "Clip" : "Clips"} in HD eingereiht${r.podId ? ` auf Pod ${r.podId}` : ""}.`);
            } catch (err) {
              setError(errText(err));
            }
          }}
        />
      )}
    </main>
  );
}

/** Aufgeklappte Zeile: Clip ansehen, Anfang/Ende an der aktuellen Stelle setzen, verschieben, doppeln */
function TrimEditor({ clip, index, count, onTrim, onMove, onCopy, reason }: { clip: CutClip; index: number; count: number; onTrim: (start: number, end: number | null) => void; onMove: (delta: number) => void; onCopy: () => void; reason?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const at = () => Math.round((video.current?.currentTime ?? 0) * 100) / 100;
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
  return (
    <div className="space-y-2 border-t border-line p-2">
      <video ref={video} src={viewUrl(clip)} controls playsInline preload="metadata" className="max-h-72 w-full rounded-lg bg-black" />
      <div className="flex gap-2">
        <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" onClick={() => onTrim(at(), clip.end)}>
          Anfang hier
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" onClick={() => onTrim(clip.start, at())}>
          Ende hier
        </button>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <label className="flex flex-1 items-center gap-2 text-muted">
          Von
          <input
            type="number"
            inputMode="decimal"
            className="input"
            min={0}
            step={0.1}
            value={clip.start}
            aria-label="Anfang in Sekunden"
            onChange={(e) => {
              const v = num(e.target.value);
              if (v === null || Number.isFinite(v)) onTrim(v ?? 0, clip.end);
            }}
          />
        </label>
        <label className="flex flex-1 items-center gap-2 text-muted">
          bis
          <input
            type="number"
            inputMode="decimal"
            className="input"
            min={0}
            step={0.1}
            value={clip.end ?? ""}
            placeholder={clip.duration ? `${Math.round(clip.duration * 10) / 10}` : "Ende"}
            aria-label="Ende in Sekunden"
            onChange={(e) => {
              const v = num(e.target.value);
              if (v === null || Number.isFinite(v)) onTrim(clip.start, v);
            }}
          />
        </label>
        <span className="text-muted">s</span>
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" disabled={index === 0} onClick={() => onMove(-1)}>
          ↑ Nach oben
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" disabled={index === count - 1} onClick={() => onMove(1)}>
          ↓ Nach unten
        </button>
        <button type="button" className="btn btn-ghost min-h-10 flex-1 px-2 text-sm" onClick={onCopy}>
          Doppeln
        </button>
      </div>
      {isTrimmed(clip) && (
        <button type="button" className="text-sm text-accent underline" onClick={() => onTrim(0, null)}>
          Kürzen zurücksetzen
        </button>
      )}
      {reason && <p className="text-xs text-muted">Kein HD möglich: {reason}.</p>}
    </div>
  );
}

/** Videos aus der Galerie wählen – in der Reihenfolge des Antippens */
function ClipPicker({ onClose, onAdd }: { onClose: () => void; onAdd: (items: VideoItem[]) => void }) {
  const [source, setSource] = useState<"video" | "hd">("video");
  const [items, setItems] = useState<VideoItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [picked, setPicked] = useState<VideoItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const keyOf = (it: VideoItem) => `${it.subfolder}/${it.filename}`;

  const fetchPage = useCallback(
    async (before: string | null) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ kind: "video", limit: "90", ...(source === "hd" ? { folder: "hd" } : { nohd: "1" }), ...(before ? { before } : {}) });
        const r = await api<{ items: VideoItem[]; next: string | null }>(`/api/history?${qs}`);
        setItems((list) => (before ? [...(list ?? []), ...r.items] : r.items));
        setNext(r.next);
        setError(null);
      } catch (err) {
        setError(errText(err));
      } finally {
        setLoading(false);
      }
    },
    [source],
  );
  useEffect(() => {
    setItems(null);
    fetchPage(null);
  }, [fetchPage]);

  const toggle = (it: VideoItem) => setPicked((list) => (list.some((p) => keyOf(p) === keyOf(it)) ? list.filter((p) => keyOf(p) !== keyOf(it)) : [...list, it]));

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-bg" role="dialog" aria-modal="true" aria-label="Clips hinzufügen" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h2 className="font-semibold">Clips hinzufügen</h2>
        <button type="button" className="btn btn-ghost min-h-10 px-3 text-sm" onClick={onClose}>
          Schließen
        </button>
      </div>
      <div className="space-y-2 px-3 py-2">
        <Segmented
          value={source}
          options={[
            { value: "video", label: "Videos" },
            { value: "hd", label: "HD" },
          ]}
          onChange={(v) => setSource(v)}
        />
        <p className="text-xs text-muted">In der Reihenfolge antippen, in der die Clips im Schnitt stehen sollen. Neueste zuerst.</p>
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {items && !items.length && <p className="text-sm text-muted">Keine Videos gefunden.</p>}
        <div className="grid grid-cols-3 gap-1.5">
          {(items ?? []).map((it) => {
            const n = picked.findIndex((p) => keyOf(p) === keyOf(it));
            return (
              <button key={it.promptId + keyOf(it)} type="button" data-testid="pick-item" className={`relative block overflow-hidden rounded-lg bg-card text-left ${n >= 0 ? "ring-4 ring-inset ring-accent" : ""}`} onClick={() => toggle(it)}>
                <span className="block aspect-square w-full">
                  <video src={viewUrl(it) + "#t=0.1"} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                </span>
                {n >= 0 && <span className="absolute right-1.5 top-1.5 z-10 flex h-6 min-w-6 items-center justify-center rounded-full bg-accent px-1 text-xs font-bold text-white">{n + 1}</span>}
                <span className="block truncate px-1.5 py-1 text-xs text-soft">{it.label}</span>
              </button>
            );
          })}
        </div>
        {next && (
          <button type="button" className="btn btn-ghost mt-2 w-full" disabled={loading} onClick={() => fetchPage(next)}>
            {loading ? "Lade …" : "Mehr laden"}
          </button>
        )}
        {!items && !error && <p className="text-sm text-muted">Lade …</p>}
      </div>
      <div className="border-t border-line p-3">
        <button type="button" className="btn btn-primary w-full" disabled={!picked.length} onClick={() => onAdd(picked)}>
          {picked.length ? `${picked.length} ${picked.length === 1 ? "Clip" : "Clips"} hinzufügen` : "Clips antippen"}
        </button>
      </div>
    </div>
  );
}

/** Spielt die Clips nacheinander ab (mit dem Kürzen). Ein Videoelement für alle, damit iOS den Ton durchlässt. */
function Preview({ clips, onClose }: { clips: CutClip[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [ended, setEnded] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const clip = clips[Math.min(i, clips.length - 1)];
  const src = viewUrl(clip) + `#t=${clip.start}`;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    setEnded(false);
    v.src = src;
    v.load();
    v.play().catch(() => {});
  }, [src, i]);

  const restart = () => {
    const v = video.current;
    if (i !== 0) return setI(0);
    if (!v) return;
    v.currentTime = clip.start;
    v.play().catch(() => {});
    setEnded(false);
  };
  const go = (n: number) => {
    if (n >= clips.length) {
      video.current?.pause();
      setEnded(true);
    } else setI(Math.max(0, n));
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-modal="true" aria-label="Vorschau" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 truncate" data-testid="preview-pos">
          Clip {Math.min(i, clips.length - 1) + 1} / {clips.length} · {clip.label}
        </span>
        <button type="button" className="btn btn-ghost min-h-10 px-3 text-sm" onClick={onClose}>
          Schließen
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <video
          ref={video}
          controls
          playsInline
          className="max-h-full max-w-full"
          onEnded={() => go(i + 1)}
          onTimeUpdate={(e) => {
            if (clip.end !== null && e.currentTarget.currentTime >= clip.end && !e.currentTarget.paused) go(i + 1);
          }}
        />
      </div>
      <div className="flex items-center gap-2 p-3">
        <button type="button" className="btn btn-ghost flex-1" disabled={i === 0} onClick={() => go(i - 1)}>
          ◀ Zurück
        </button>
        {ended ? (
          <button type="button" className="btn btn-primary flex-1" onClick={restart}>
            Von vorn
          </button>
        ) : (
          <button type="button" className="btn btn-ghost flex-1" disabled={i >= clips.length - 1} onClick={() => go(i + 1)}>
            Weiter ▶
          </button>
        )}
      </div>
      <p className="px-3 pb-2 text-center text-xs text-muted">Zwischen den Clips lädt die Vorschau kurz nach – im fertigen Video sind die Übergänge nahtlos.</p>
    </div>
  );
}
