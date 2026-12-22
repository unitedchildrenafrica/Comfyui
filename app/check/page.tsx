"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckMergeDialog } from "@/components/CheckMerge";
import { CheckTitleDialog } from "@/components/CheckTitle";
import { MegaDialog, MegaUploads } from "@/components/Mega";
import { ErrorBox } from "@/components/ui";
import { CHECK_FOLDERS, type CheckFolder, type CheckItem, type CheckSet, checkFolder, nextOpen } from "@/lib/check";
import { api, loadLocal, saveLocal } from "@/lib/client";
import { type MegaUpload, megaActive } from "@/lib/mega";

const fileUrl = (set: string, name: string, extra: Record<string, string> = {}) => `/api/check/file?${new URLSearchParams({ set, name, ...extra })}`;
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const files = (n: number) => `${n} ${n === 1 ? "Datei" : "Dateien"}`;

interface Step {
  action: "keep" | "drop";
  item: CheckItem;
  /** Position in der Liste, an der das Bild stand (für Rückgängig nach ✗) */
  index: number;
}

export default function CheckPage() {
  const [sets, setSets] = useState<CheckSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Wasserzeichen beim Herunterladen – gleicher Schalter wie in der Galerie
  const [wmReady, setWmReady] = useState(false);
  const [wmOn, setWmOn] = useState(false);
  const wm = wmReady && wmOn;
  const zipUrl = (set: string) => `/api/check/zip?${new URLSearchParams({ set, ...(wm ? { wm: "1" } : {}) })}`;

  const load = useCallback(async () => {
    try {
      setSets((await api<{ sets: CheckSet[] }>("/api/check")).sets);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    setWmOn(loadLocal<boolean>("pf.gallery.wm", false));
    api<{ ready: boolean }>("/api/watermark").then((r) => setWmReady(r.ready), () => {});
  }, [load]);

  // ---------- Mega: Set als Ordner aufs eigene Konto, danach Freigabe-Link ----------
  const [mega, setMega] = useState<{ set: string; count: number; bytes: number } | null>(null);
  const [uploads, setUploads] = useState<MegaUpload[]>([]);
  const loadUploads = useCallback(() => {
    api<{ uploads: MegaUpload[] }>("/api/mega").then((r) => setUploads(r.uploads), () => {});
  }, []);
  useEffect(loadUploads, [loadUploads]);
  const uploading = uploads.some(megaActive);
  useEffect(() => {
    if (!uploading) return;
    const t = setInterval(loadUploads, 2000);
    return () => clearInterval(t);
  }, [uploading, loadUploads]);

  const act = async <T,>(json: Record<string, unknown>, done?: string | ((r: T) => string)) => {
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      const r = await api<T>("/api/check", { method: "POST", json });
      if (done) setMsg((typeof done === "string" ? done : done(r)) || null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ---------- Drei Ordner: Customs (Sets mit Kunde), General (ohne Kunde), Own (von Hand dorthin gelegt) ----------
  const [folder, setFolder] = useState<CheckFolder>("customs");
  const [folderChosen, setFolderChosen] = useState(false);
  const openFolder = (f: CheckFolder) => {
    setFolder(f);
    setFolderChosen(true);
    saveLocal("pf.check.folder", { f });
  };
  useEffect(() => {
    const f = loadLocal<{ f: CheckFolder | null }>("pf.check.folder", { f: null }).f;
    if (CHECK_FOLDERS.some((x) => x.id === f) && f) {
      setFolder(f);
      setFolderChosen(true);
    }
  }, []);
  // noch nie einen Ordner gewählt: den zeigen, in dem etwas liegt
  useEffect(() => {
    if (folderChosen || !sets?.length) return;
    const first = CHECK_FOLDERS.find((f) => sets.some((s) => checkFolder(s) === f.id));
    if (first) setFolder(first.id);
  }, [sets, folderChosen]);
  const folderLabel = (f: CheckFolder) => CHECK_FOLDERS.find((x) => x.id === f)?.label ?? f;
  const shownSets = sets?.filter((s) => checkFolder(s) === folder);

  /** Für wen ein Set ist – wer prüft und verschickt, sieht so, an wen es geht */
  const customerOf = (set: string | null) => sets?.find((s) => s.name === set)?.customer ?? "";
  const editCustomer = (s: CheckSet) => {
    const v = window.prompt(
      `Wie heißt der Kunde für „${s.name}“?\nName oder E-Mail genau wie bei Patreon – dann gibt es den Knopf „Zum Patreon-Chat“.\n\nMit Kunde liegt das Set unter Customs, ohne (leer lassen) unter General${s.own ? " – dieses hier bleibt aber unter Own, bis du es zurücklegst" : ""}.`,
      s.customer,
    );
    if (v === null) return;
    act<{ customer: string }>({ action: "customer", set: s.name, customer: v }, (r) => {
      const now = checkFolder({ customer: r.customer, own: s.own });
      return now === checkFolder(s) ? "" : `„${s.name}“ liegt jetzt unter ${folderLabel(now)}.`;
    });
  };
  /** Nach „Own“ legen (darum kümmere ich mich selbst) – oder von dort zurück nach Customs/General */
  const toggleOwn = (s: CheckSet) => act({ action: "own", set: s.name, own: !s.own }, `„${s.name}“ liegt jetzt unter ${folderLabel(checkFolder({ customer: s.customer, own: !s.own }))}.`);

  /** Set umbenennen – der Server räumt den Namen auf (Leerzeichen → _) und sagt, wie es jetzt heißt */
  const renameSet = (s: CheckSet) => {
    const v = window.prompt(`Neuer Name für „${s.name}“?\n\nErlaubt sind Buchstaben, Ziffern, - _ und . (aus Leerzeichen wird _).`, s.name);
    if (v === null || v.trim() === s.name) return;
    act<{ name: string }>({ action: "rename", set: s.name, name: v }, (r) => `„${s.name}“ heißt jetzt „${r.name}“`).then(loadUploads);
  };

  // ---------- Zwei Sets zusammenlegen („Set_1_bonus“ → „Set_1“) ----------
  const [mergeFrom, setMergeFrom] = useState<CheckSet | null>(null);
  const mergeInto = (into: CheckSet) => {
    const from = mergeFrom;
    if (!from) return;
    const customers = from.customer && into.customer && from.customer !== into.customer ? `\n\nKunde bleibt „${into.customer}“ (bei „${from.name}“ stand „${from.customer}“).` : "";
    if (!window.confirm(`${files(from.count)} aus „${from.name}“ nach „${into.name}“ verschieben?\n\n„${from.name}“ gibt es danach nicht mehr – es bleibt nur „${into.name}“.${customers}`)) return;
    setMergeFrom(null);
    act<{ moved: number; duplicates: number }>(
      { action: "merge", set: from.name, into: into.name },
      (r) => `${files(r.moved)} aus „${from.name}“ ${r.moved === 1 ? "liegt" : "liegen"} jetzt in „${into.name}“${r.duplicates ? ` · ${r.duplicates} ${r.duplicates === 1 ? "war" : "waren"} dort schon vorhanden` : ""}.`,
    ).then(loadUploads);
  };

  // ---------- Prüfen ----------
  const [review, setReview] = useState<string | null>(null);
  const [items, setItems] = useState<CheckItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [history, setHistory] = useState<Step[]>([]);
  const [dropped, setDropped] = useState(0);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [loadingSet, setLoadingSet] = useState(false);

  // ---------- Bilder benennen: Titel eingeben → Titel 1, Titel 2 … ----------
  const [naming, setNaming] = useState<{ set: string; count: number; title: string } | null>(null);
  const [namingBusy, setNamingBusy] = useState(false);
  const [namingError, setNamingError] = useState<string | null>(null);
  /** Titel und „schon so benannt?“ des Sets, das gerade geprüft wird */
  const [reviewTitle, setReviewTitle] = useState({ title: "", named: false });
  /** in dieser Prüfung schon nach dem Titel gefragt */
  const askedTitle = useRef(false);
  const askTitle = (set: string, count: number, title: string) => {
    setNamingError(null);
    setNaming({ set, count, title });
  };

  const openSet = async (set: string) => {
    setLoadingSet(true);
    setReviewError(null);
    try {
      const r = await api<{ items: CheckItem[]; trash: number; title: string; named: boolean }>(`/api/check?set=${encodeURIComponent(set)}`);
      setReviewTitle({ title: r.title, named: r.named });
      askedTitle.current = false;
      setItems(r.items);
      setIdx(Math.max(0, nextOpen(r.items, 0)));
      setHistory([]);
      setDropped(0);
      setReview(set);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingSet(false);
    }
  };
  const closeReview = () => {
    setReview(null);
    load();
  };

  const open = items.filter((i) => !i.kept).length;
  const done = review !== null && open === 0;
  const current = review !== null && !done ? items[idx] : null;

  // Gerade fertig geprüft (letztes Bild entschieden): nach dem Titel für die Bilder fragen
  useEffect(() => {
    if (!review || !done || !items.length || !history.length || reviewTitle.named || askedTitle.current) return;
    askedTitle.current = true;
    askTitle(review, items.length, reviewTitle.title);
  }, [review, done, items.length, history.length, reviewTitle]);

  const saveTitle = async (title: string) => {
    if (!naming) return;
    const { set } = naming;
    setNamingBusy(true);
    setNamingError(null);
    try {
      const r = await api<{ title: string; count: number; renamed: number }>("/api/check", { method: "POST", json: { action: "title", set, title } });
      const said = r.count === 1 ? `Das Bild in „${set}“ heißt jetzt „${r.title} 1“.` : `Die ${r.count} Dateien in „${set}“ heißen jetzt „${r.title} 1“ bis „${r.title} ${r.count}“.`;
      setNaming(null);
      if (review === set) {
        // die Namen haben sich geändert: Liste neu holen (Rückgängig bezieht sich auf die alten Namen)
        const fresh = await api<{ items: CheckItem[]; title: string; named: boolean }>(`/api/check?set=${encodeURIComponent(set)}`);
        setItems(fresh.items);
        setIdx(Math.max(0, nextOpen(fresh.items, 0)));
        setHistory([]);
        setReviewTitle({ title: fresh.title, named: fresh.named });
        setReviewError(null);
      }
      setMsg(said);
      await load();
    } catch (err) {
      setNamingError((err as Error).message);
    } finally {
      setNamingBusy(false);
    }
  };
  const titleDialog = naming && (
    <CheckTitleDialog key={naming.set} set={naming.set} count={naming.count} initial={naming.title} busy={namingBusy} error={namingError} onSave={saveTitle} onClose={() => setNaming(null)} />
  );

  /** Aktion an den Server; schlägt sie fehl, den echten Stand neu laden */
  const send = (set: string, action: string, file: string) =>
    api("/api/check", { method: "POST", json: { action, set, file } }).catch(async (err) => {
      setReviewError((err as Error).message);
      try {
        const r = await api<{ items: CheckItem[] }>(`/api/check?set=${encodeURIComponent(set)}`);
        setItems(r.items);
        setIdx(Math.max(0, nextOpen(r.items, 0)));
        setHistory([]);
      } catch {}
    });

  const decide = (action: "keep" | "drop") => {
    if (!review || !current) return;
    setReviewError(null);
    const item = current;
    let nextItems: CheckItem[];
    let from: number;
    if (action === "keep") {
      nextItems = items.map((i) => (i.name === item.name ? { ...i, kept: true } : i));
      from = idx + 1;
    } else {
      nextItems = items.filter((i) => i.name !== item.name);
      from = idx;
      setDropped((n) => n + 1);
    }
    setItems(nextItems);
    setIdx(Math.max(0, nextOpen(nextItems, from)));
    setHistory((h) => [...h, { action, item, index: idx }]);
    send(review, action, item.name);
  };

  const undo = () => {
    if (!review || !history.length) return;
    setReviewError(null);
    const last = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    if (last.action === "drop") {
      const copy = [...items];
      copy.splice(Math.min(last.index, copy.length), 0, { ...last.item, kept: false });
      setItems(copy);
      setIdx(Math.min(last.index, copy.length - 1));
      setDropped((n) => Math.max(0, n - 1));
    } else {
      setItems(items.map((i) => (i.name === last.item.name ? { ...i, kept: false } : i)));
      setIdx(Math.max(0, items.findIndex((i) => i.name === last.item.name)));
    }
    send(review, "undo", last.item.name);
  };

  const skip = () => {
    if (!current) return;
    const n = nextOpen(items, idx + 1);
    if (n >= 0) setIdx(n);
  };

  const again = async () => {
    if (!review) return;
    await api("/api/check", { method: "POST", json: { action: "reset", set: review } }).catch(() => {});
    await openSet(review);
  };

  // Tastatur (iPad mit Tastatur, PC): → / Enter = behalten, ← / Entf = aussortieren, Z = Rückgängig
  useEffect(() => {
    // im Titel-Feld gehören die Tasten dem Feld
    if (review === null || naming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === "Enter") decide("keep");
      else if (e.key === "ArrowLeft" || e.key === "Delete" || e.key === "Backspace") decide("drop");
      else if (e.key.toLowerCase() === "z") undo();
      else if (e.key === "Escape") closeReview();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Wischen: nach rechts = behalten, nach links = aussortieren (nicht beim Zoomen mit zwei Fingern)
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState(0);
  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;

  // nächstes Bild schon mal laden, damit es beim Tippen sofort da ist
  const upcoming = review !== null && current ? items[nextOpen(items, idx + 1)] : null;
  useEffect(() => {
    if (!review || !upcoming || upcoming.kind !== "image" || upcoming.name === current?.name) return;
    const img = new Image();
    img.src = fileUrl(review, upcoming.name);
  }, [review, upcoming, current]);

  const megaDialog = mega && (
    <MegaDialog
      set={mega.set}
      customer={customerOf(mega.set)}
      count={mega.count}
      bytes={mega.bytes}
      wm={wm}
      onClose={() => setMega(null)}
      onStarted={(u) => {
        setMega(null);
        setUploads((list) => [u, ...list]);
        setTimeout(loadUploads, 600);
        setMsg(`☁ „${u.name}“ wird zu Mega hochgeladen – den Link findest du gleich unter Mega-Uploads.`);
        // aus der Prüfung zurück zur Übersicht: dort steht der Fortschritt
        if (review !== null) closeReview();
      }}
    />
  );

  if (review !== null) {
    const kept = items.filter((i) => i.kept).length;
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col bg-black md:flex-row"
        style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)", paddingRight: "env(safe-area-inset-right)", paddingLeft: "env(safe-area-inset-left)" }}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 p-3 text-sm">
            <button type="button" className="btn btn-ghost px-3" onClick={closeReview} aria-label="Schließen">
              ✕
            </button>
            <span className="min-w-0 flex-1 truncate text-center">
              <span className="font-medium">{review}</span>
              {customerOf(review) && <span className="text-accent"> · 👤 {customerOf(review)}</span>}
              <span className="text-muted">
                {" "}
                · {open} offen · {kept} ✓{dropped ? ` · ${dropped} ✗` : ""}
              </span>
            </span>
            <a className="btn btn-ghost px-3" href={zipUrl(review)} download aria-label="Set als ZIP herunterladen">
              ⬇ ZIP{wm ? " 💧" : ""}
            </a>
          </div>
          <div className="h-1 bg-white/10" aria-hidden>
            <div className="h-full bg-emerald-500 transition-all" style={{ width: `${items.length + dropped ? ((kept + dropped) / (items.length + dropped)) * 100 : 0}%` }} />
          </div>

          {current ? (
            <div
              className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center overflow-hidden"
              onTouchStart={(e) => {
                touch.current = e.touches.length === 1 && !zoomed() ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
              }}
              onTouchMove={(e) => {
                if (!touch.current || e.touches.length !== 1) {
                  touch.current = null;
                  setDrag(0);
                  return;
                }
                setDrag(e.touches[0].clientX - touch.current.x);
              }}
              onTouchEnd={(e) => {
                const start = touch.current;
                touch.current = null;
                setDrag(0);
                if (!start) return;
                const dx = e.changedTouches[0].clientX - start.x;
                const dy = e.changedTouches[0].clientY - start.y;
                if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 1.5) decide(dx > 0 ? "keep" : "drop");
              }}
            >
              <div className="flex h-full w-full items-center justify-center" style={{ transform: `translateX(${drag}px) rotate(${drag / 40}deg)`, transition: drag ? "none" : "transform 0.15s" }}>
                {current.kind === "video" ? (
                  <video key={current.name} src={fileUrl(review, current.name)} controls playsInline autoPlay muted loop className="max-h-full max-w-full" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={current.name} src={fileUrl(review, current.name)} alt={current.name} className="max-h-full max-w-full select-none object-contain" draggable={false} />
                )}
              </div>
              {Math.abs(drag) > 30 && (
                <span
                  className={`pointer-events-none absolute top-6 rounded-xl border-4 px-4 py-1 text-3xl font-bold ${drag > 0 ? "left-6 border-emerald-400 text-emerald-400" : "right-6 border-red-500 text-red-500"}`}
                  style={{ opacity: Math.min(1, Math.abs(drag) / 90) }}
                  aria-hidden
                >
                  {drag > 0 ? "✓" : "✗"}
                </span>
              )}
              <span className="pointer-events-none absolute bottom-2 left-1/2 max-w-[90%] -translate-x-1/2 truncate rounded bg-black/60 px-2 py-0.5 text-xs text-muted">{current.name}</span>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-5xl" aria-hidden>
                {items.length ? "🎉" : "🗑"}
              </p>
              <p className="text-lg font-semibold">{items.length ? "Fertig geprüft" : "Alles aussortiert"}</p>
              <p className="text-sm text-muted">
                {kept} behalten{dropped ? ` · ${dropped} aussortiert` : ""}
              </p>
              {items.length > 0 && reviewTitle.named && (
                <p className="text-sm text-soft">
                  🏷 Die Bilder heißen „{reviewTitle.title} 1“{items.length > 1 ? ` bis „${reviewTitle.title} ${items.length}“` : ""}
                </p>
              )}
              <div className="flex w-full max-w-sm flex-col gap-2">
                {items.length > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={() => askTitle(review, items.length, reviewTitle.title)}>
                    🏷 {reviewTitle.named ? "Bilder anders benennen" : "Bilder benennen"}
                  </button>
                )}
                {items.length > 0 && (
                  <a className="btn btn-primary h-14 text-lg" href={zipUrl(review)} download>
                    ⬇ {files(items.length)} als ZIP{wm ? " 💧" : ""}
                  </a>
                )}
                {items.length > 0 && (
                  <button type="button" className="btn btn-ghost h-14 text-lg" onClick={() => setMega({ set: review, count: items.length, bytes: items.reduce((n, i) => n + i.size, 0) })}>
                    ☁ Zu Mega hochladen{wm ? " 💧" : ""}
                  </button>
                )}
                {history.length > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={undo}>
                    ↩ Letzte Entscheidung zurücknehmen
                  </button>
                )}
                {items.length > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={again}>
                    🔁 Nochmal prüfen
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={closeReview}>
                  Zur Übersicht
                </button>
              </div>
            </div>
          )}
          {reviewError && <p className="px-3 pb-1 text-center text-sm text-red-300">{reviewError}</p>}
        </div>

        {current && (
          // Handy: unten quer (Daumen) · iPad/quer: rechts untereinander
          <div className="flex shrink-0 items-center justify-center gap-4 p-3 md:w-36 md:flex-col md:gap-6 md:p-4">
            <button
              type="button"
              className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-red-500 bg-red-500/15 text-4xl text-red-400 transition active:scale-90 active:bg-red-500/40 md:h-24 md:w-24"
              onClick={() => decide("drop")}
              aria-label="Aussortieren (löschen)"
            >
              ✗
            </button>
            <div className="flex flex-col items-center gap-2 md:order-last">
              <button type="button" className="btn btn-ghost min-h-11 px-3 text-sm" disabled={!history.length} onClick={undo} aria-label="Rückgängig">
                ↩ Zurück
              </button>
              <button type="button" className="btn btn-ghost min-h-11 px-3 text-sm" disabled={open < 2} onClick={skip}>
                Später ›
              </button>
            </div>
            <button
              type="button"
              className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-emerald-400 bg-emerald-400/15 text-4xl text-emerald-400 transition active:scale-90 active:bg-emerald-400/40 md:h-24 md:w-24"
              onClick={() => decide("keep")}
              aria-label="Behalten"
            >
              ✓
            </button>
          </div>
        )}
        {megaDialog}
        {titleDialog}
      </div>
    );
  }

  // ---------- Übersicht ----------
  return (
    <main className="page md:max-w-4xl">
      <div className="flex items-center justify-between px-1">
        <h1 className="text-lg font-semibold">Check ✅</h1>
        <button type="button" className="text-sm text-accent underline" onClick={load}>
          Aktualisieren
        </button>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
      {msg && <p className="px-1 text-sm text-soft">{msg}</p>}
      {wmReady && (
        <label className="card flex min-h-11 items-center gap-3 px-3 text-sm">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={wmOn}
            onChange={(e) => {
              setWmOn(e.target.checked);
              saveLocal("pf.gallery.wm", e.target.checked);
            }}
          />
          <span className="flex-1">💧 mit Wasserzeichen herunterladen / hochladen</span>
          <span className="text-xs text-muted">{wmOn ? "an" : "aus"}</span>
        </label>
      )}
      <MegaUploads uploads={uploads} onChange={loadUploads} />
      {sets === null && !error && <p className="px-1 text-sm text-muted">Lade …</p>}
      {sets?.length === 0 && (
        <div className="card space-y-2 p-4 text-sm text-muted">
          <p className="text-base font-medium text-soft">Noch keine Sets zum Prüfen.</p>
          <p>
            In der{" "}
            <Link href="/galerie" className="text-accent underline">
              Galerie
            </Link>{" "}
            auf <b>Verwalten</b> tippen, einen Ordner wählen oder Bilder auswählen und dann <b>✅ Nach Check kopieren</b>. In der Galerie bleibt alles.
          </p>
          <p>Hier gehst du das Set dann Bild für Bild durch: ✗ aussortieren, ✓ behalten. Danach lädst du es als ZIP herunter oder mit ☁ Mega direkt als Ordner auf dein Mega-Konto – mit Link zum Weiterschicken.</p>
        </div>
      )}
      {!!sets?.length && (
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Ordner">
          {CHECK_FOLDERS.map((f) => {
            const n = sets.filter((s) => checkFolder(s) === f.id).length;
            const active = folder === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                className={`flex min-h-14 items-center gap-1.5 rounded-2xl border px-2.5 text-left ${active ? "border-accent bg-accent/15 text-text" : "border-line bg-card text-soft"}`}
                onClick={() => openFolder(f.id)}
              >
                <span className="hidden text-xl sm:inline" aria-hidden>
                  {active ? "📂" : "📁"}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium sm:text-base">{f.label}</span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${active ? "bg-accent text-white" : "bg-line text-soft"}`}>{n}</span>
              </button>
            );
          })}
        </div>
      )}
      {!!sets?.length && shownSets?.length === 0 && (
        <p className="card p-4 text-sm text-muted">
          {folder === "customs"
            ? "Keine Customs. Ein Set landet hier, sobald ein Kunde eingetragen ist – beim Schicken aus der Galerie oder unter General mit „👤 Kunde eintragen“."
            : folder === "general"
              ? "Nichts unter General. Hier liegen die Sets ohne Kunde."
              : "Nichts unter Own. Hierhin legst du Sets, um die du dich selbst kümmern musst: an der Set-Karte auf „📌 Nach Own“ tippen."}
        </p>
      )}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {shownSets?.map((s) => {
          const open = s.count - s.kept;
          const finished = s.count > 0 && open === 0;
          return (
            <li key={s.name} className="card overflow-hidden">
              <button type="button" className="flex w-full items-stretch gap-3 p-3 text-left" disabled={loadingSet || !s.count} onClick={() => openSet(s.name)}>
                <span className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-bg">
                  {s.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={fileUrl(s.name, s.cover, { thumb: "1" })} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-3xl" aria-hidden>
                      {s.count ? "🎬" : "📁"}
                    </span>
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col justify-center gap-1">
                  <span className="truncate font-medium">{s.name}</span>
                  {s.customer && <span className="truncate text-sm font-medium text-accent">👤 {s.customer}</span>}
                  <span className="text-xs text-muted">
                    {files(s.count)}
                    {s.bytes ? ` · ${size(s.bytes)}` : ""}
                  </span>
                  <span className="block h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                    <span className="block h-full bg-emerald-500" style={{ width: `${s.count ? (s.kept / s.count) * 100 : 0}%` }} />
                  </span>
                  <span className={`text-xs ${finished ? "text-emerald-400" : "text-soft"}`}>
                    {!s.count ? "leer" : finished ? "✓ fertig geprüft" : s.kept ? `${open} offen · ${s.kept} ✓` : "noch nicht geprüft"}
                    {s.trash ? ` · ${s.trash} ✗` : ""}
                  </span>
                </span>
              </button>
              <div className="flex flex-wrap items-center gap-x-3 px-3 pb-1 text-xs">
                <button type="button" className="min-h-9 text-left text-muted underline" disabled={busy} onClick={() => editCustomer(s)}>
                  {s.customer ? "✎ Kunde ändern" : "👤 Kunde eintragen"}
                </button>
                <button type="button" className="min-h-9 text-left text-muted underline" disabled={busy} aria-label={`Set ${s.name} umbenennen`} onClick={() => renameSet(s)}>
                  ✎ Set umbenennen
                </button>
                {s.count > 0 && (
                  <button type="button" className="min-h-9 text-left text-muted underline" disabled={busy} aria-label={`Bilder in Set ${s.name} benennen`} onClick={() => askTitle(s.name, s.count, s.title ?? "")}>
                    🏷 Bilder benennen
                  </button>
                )}
                {(sets?.length ?? 0) > 1 && (
                  <button type="button" className="min-h-9 text-left text-muted underline" disabled={busy} aria-label={`Set ${s.name} in ein anderes Set legen`} onClick={() => setMergeFrom(s)}>
                    ↪ In anderes Set
                  </button>
                )}
                <button type="button" className="min-h-9 text-left text-muted underline" disabled={busy} aria-label={s.own ? `Set ${s.name} aus Own zurücklegen` : `Set ${s.name} nach Own verschieben`} onClick={() => toggleOwn(s)}>
                  {s.own ? `↩ Zurück nach ${folderLabel(checkFolder({ customer: s.customer }))}` : "📌 Nach Own"}
                </button>
                {s.chatUrl ? (
                  <a className="flex min-h-9 items-center text-accent underline" href={s.chatUrl} target="_blank" rel="noreferrer">
                    💬 Zum Patreon-Chat
                  </a>
                ) : s.chatMissing ? (
                  <span className="text-amber-200">nicht bei Patreon gefunden</span>
                ) : null}
              </div>
              <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 px-3 pb-3">
                <button type="button" className="btn btn-primary px-2" disabled={loadingSet || !s.count} onClick={() => openSet(s.name)}>
                  {finished ? "Ansehen" : s.kept ? "▶ Weiter" : "▶ Prüfen"}
                </button>
                {s.count ? (
                  <a className="btn btn-ghost px-2" href={zipUrl(s.name)} download>
                    ⬇ ZIP{wm ? " 💧" : ""}
                  </a>
                ) : (
                  <span />
                )}
                {s.count ? (
                  <button type="button" className="btn btn-ghost px-2" aria-label={`Set ${s.name} zu Mega hochladen`} onClick={() => setMega({ set: s.name, count: s.count, bytes: s.bytes })}>
                    ☁ Mega{wm ? " 💧" : ""}
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  className="btn btn-danger px-3"
                  disabled={busy}
                  aria-label={`Set ${s.name} löschen`}
                  onClick={() => {
                    if (window.confirm(`Set „${s.name}“ mit ${files(s.count)} endgültig löschen?\n\nVorher herunterladen, wenn du die Bilder noch brauchst.`)) act({ action: "delete-set", set: s.name }, `Set „${s.name}“ gelöscht`);
                  }}
                >
                  🗑
                </button>
              </div>
              {s.trash > 0 && (
                <button
                  type="button"
                  className="w-full border-t border-line px-3 py-2 text-left text-xs text-muted"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`${files(s.trash)} aus „${s.name}“ endgültig löschen?`)) act({ action: "purge", set: s.name }, "Papierkorb geleert");
                  }}
                >
                  🗑 {files(s.trash)} aussortiert – tippen zum endgültigen Löschen (sonst automatisch nach 7 Tagen)
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {megaDialog}
      {titleDialog}
      {mergeFrom && sets && (
        <CheckMergeDialog from={mergeFrom} sets={sets} busy={busy} thumb={(s) => (s.cover ? fileUrl(s.name, s.cover, { thumb: "1" }) : null)} onPick={mergeInto} onClose={() => setMergeFrom(null)} />
      )}
    </main>
  );
}
