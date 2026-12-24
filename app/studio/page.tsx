"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { studioMedia, studioPost, useStudio, type StudioMedia } from "@/components/studio/useStudio";
import { ComfyDown, ErrorBox, Segmented, Select } from "@/components/ui";
import { type ApiError, viewUrl } from "@/lib/client";
import { STUDIO_FOLDER, type Verdict, clipKey, postText } from "@/lib/studio";

type Filter = "open" | "keep" | "fav" | "drop";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "open", label: "Neu" },
  { value: "keep", label: "Behalten" },
  { value: "fav", label: "Favoriten" },
  { value: "drop", label: "Weg" },
];
const EMPTY: Record<Filter, string> = {
  open: "Keine unbewerteten Reels.",
  keep: "Noch nichts behalten.",
  fav: "Noch keine Favoriten.",
  drop: "Nichts aussortiert.",
};
const VERDICT_BUTTONS: { value: Verdict; label: string }[] = [
  { value: "drop", label: "Weg" },
  { value: "keep", label: "Behalten" },
  { value: "fav", label: "Favorit" },
];

/** „ki-influencer/jade/reels/…“ → „jade“ */
const figureOf = (f: { subfolder: string }) => f.subfolder.split("/")[1] ?? "";
const isReel = (f: { subfolder: string }) => f.subfolder.split("/")[2] === "reels";

export default function ReelsPage() {
  const { data, setData, error, load } = useStudio();
  const [items, setItems] = useState<StudioMedia[] | null>(null);
  const [mediaError, setMediaError] = useState<ApiError | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [figure, setFigure] = useState("");
  const [filter, setFilter] = useState<Filter>("open");
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const loadMedia = useCallback(async () => {
    try {
      setItems((await studioMedia(STUDIO_FOLDER, "video")).filter(isReel));
      setMediaError(null);
    } catch (err) {
      setMediaError(err as ApiError);
    }
  }, []);
  useEffect(() => {
    loadMedia();
  }, [loadMedia]);

  const verdictOf = useCallback((f: StudioMedia): Filter => data?.verdicts[clipKey(f)] ?? "open", [data]);
  const ofFigure = useMemo(() => (items ?? []).filter((i) => !figure || figureOf(i) === figure), [items, figure]);
  const shown = useMemo(() => ofFigure.filter((i) => verdictOf(i) === filter), [ofFigure, verdictOf, filter]);
  const count = (f: Filter) => ofFigure.filter((i) => verdictOf(i) === f).length;

  // Im Vollbild gilt die Reihenfolge der ganzen Figur – sonst spränge die Ansicht nach jeder Bewertung weg
  const current = open ? ofFigure.find((i) => clipKey(i) === open) : undefined;
  const step = (d: number) => {
    const i = ofFigure.findIndex((x) => clipKey(x) === open);
    const next = ofFigure[i + d];
    if (next) {
      setOpen(clipKey(next));
      setCopied(false);
    }
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const rate = async (f: StudioMedia, v: Verdict) => {
    setActionError(null);
    const verdict = data?.verdicts[clipKey(f)] === v ? null : v;
    try {
      const r = await studioPost<{ verdicts: Record<string, Verdict> }>({ action: "verdict", file: { filename: f.filename, subfolder: f.subfolder, promptId: f.promptId }, verdict });
      setData((d) => d && { ...d, verdicts: r.verdicts });
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const removeDropped = async () => {
    if (!window.confirm(`${shown.length} aussortierte Reels endgültig löschen?`)) return;
    setActionError(null);
    try {
      const r = await studioPost<{ failed: string[] }>({ action: "delete", files: shown.map((f) => ({ filename: f.filename, subfolder: f.subfolder, promptId: f.promptId })) });
      if (r.failed.length) setActionError(`Nicht gelöscht: ${r.failed.join(", ")}`);
      await Promise.all([load(), loadMedia()]);
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const reel = current && data?.reels.find((r) => r.videoJobs.includes(current.promptId));
  const nameOf = (id: string) => data?.figures.find((f) => f.id === id)?.name ?? id;
  const copy = async () => {
    if (!reel) return;
    try {
      await navigator.clipboard.writeText(postText(reel.draft));
      setCopied(true);
    } catch {
      setActionError("Kopieren nicht möglich – der Browser erlaubt den Zugriff auf die Zwischenablage nicht");
    }
  };

  return (
    <main className="page">
      <h1 className="px-1 text-lg font-semibold">Reels</h1>
      {error && <ErrorBox>{error}</ErrorBox>}
      {mediaError && (mediaError.comfyDown ? <ComfyDown onRetry={loadMedia} /> : <ErrorBox>{mediaError.message}</ErrorBox>)}
      {actionError && !current && <ErrorBox focus>{actionError}</ErrorBox>}

      {data && <Select value={figure} onChange={setFigure} options={[{ value: "", label: "Alle Figuren" }, ...data.figures.map((f) => ({ value: f.id, label: f.name }))]} />}
      <Segmented value={filter} onChange={setFilter} options={FILTERS.map((f) => ({ value: f.value, label: items && count(f.value) ? `${f.label} ${count(f.value)}` : f.label }))} />

      {!items && !mediaError && <p className="px-1 text-sm text-muted">Lädt …</p>}
      {items && shown.length === 0 && (
        <div className="card space-y-3 p-4 text-sm text-muted">
          <p>{items.length ? EMPTY[filter] : "Hier landen deine fertigen Reels."}</p>
          {!items.length && (
            <Link href="/studio/neu" className="btn btn-primary w-full">
              Erstes Reel machen
            </Link>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {shown.map((f) => (
          <button key={clipKey(f)} type="button" onClick={() => setOpen(clipKey(f))} className="relative aspect-[9/16] overflow-hidden rounded-xl bg-black" aria-label={`${nameOf(figureOf(f))}: ${f.filename} abspielen`}>
            <video src={viewUrl(f) + "#t=0.1"} muted playsInline preload="metadata" className="h-full w-full object-cover" />
            <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-2 py-1.5 text-left text-xs text-white">
              {nameOf(figureOf(f))} · {data?.reels.find((r) => r.videoJobs.includes(f.promptId))?.draft.title || f.filename}
            </span>
          </button>
        ))}
      </div>
      {filter === "drop" && shown.length > 0 && (
        <button type="button" className="btn btn-danger w-full" onClick={removeDropped}>
          {shown.length} aussortierte löschen
        </button>
      )}

      {current && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reel ansehen"
          className="fixed inset-0 z-50 flex flex-col bg-black"
          style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
          onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
          onTouchEnd={(e) => {
            const s = touch.current;
            touch.current = null;
            if (!s) return;
            const dx = e.changedTouches[0].clientX - s.x;
            const dy = e.changedTouches[0].clientY - s.y;
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
          }}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-1">
            <span className="min-w-0 truncate text-sm text-soft">
              {nameOf(figureOf(current))} · {ofFigure.indexOf(current) + 1} / {ofFigure.length}
            </span>
            <button type="button" className="btn text-soft" onClick={() => setOpen(null)}>
              Schließen
            </button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <video key={clipKey(current)} src={viewUrl(current)} controls playsInline autoPlay loop className="max-h-full max-w-full" />
          </div>
          <div className="mx-auto w-full max-w-2xl space-y-2 p-3">
            {actionError && <ErrorBox>{actionError}</ErrorBox>}
            <div className="grid grid-cols-3 gap-2">
              {VERDICT_BUTTONS.map((b) => {
                const on = verdictOf(current) === b.value;
                return (
                  <button key={b.value} type="button" aria-pressed={on} onClick={() => rate(current, b.value)} className={`btn px-2 ${on ? "btn-primary" : "btn-ghost"}`}>
                    {b.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-4 [&>*]:text-sm">
              <a className="btn btn-ghost px-1" href={viewUrl(current, { download: "1" })}>
                Download
              </a>
              <button type="button" className="btn btn-ghost px-1" onClick={copy} disabled={!reel?.draft.caption}>
                {copied ? "Kopiert" : "Caption"}
              </button>
              <Link className="btn btn-ghost px-1" href={`/studio/posts?${new URLSearchParams({ folder: current.subfolder, name: current.filename, job: current.promptId })}`}>
                Post
              </Link>
              {reel ? (
                <Link className="btn btn-ghost px-1" href={`/studio/neu?id=${reel.id}`}>
                  Bearbeiten
                </Link>
              ) : (
                <span className="btn btn-ghost px-1 opacity-40">Bearbeiten</span>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
