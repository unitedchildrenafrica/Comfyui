"use client";

import { useRef, useState } from "react";
import { studioPost, useStudio } from "@/components/studio/useStudio";
import { ErrorBox, Segmented } from "@/components/ui";
import { type StatRow, interactions, summarize } from "@/lib/studioStats";

const num = (n: number) => n.toLocaleString("de-DE");
const percent = (n: number) => n.toLocaleString("de-DE", { style: "percent", maximumFractionDigits: 1 });

export default function ZahlenPage() {
  const { data, setData, error: loadError } = useStudio();
  const [figure, setFigure] = useState("jade");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const rows = (data?.stats ?? []).filter((r) => r.figureId === figure);
  const sum = summarize(rows);
  const name = data?.figures.find((f) => f.id === figure)?.name ?? figure;

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      setNote(await fn());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const importFile = (file: File) =>
    run(async () => {
      const r = await studioPost<{ stats: StatRow[]; imported: number; skipped: number; viewsColumn: string }>({ action: "stats", figureId: figure, csv: await file.text() });
      setData((d) => d && { ...d, stats: r.stats });
      return `${r.imported} Posts eingelesen, Aufrufe aus der Spalte „${r.viewsColumn}“.${r.skipped ? ` ${r.skipped} Zeilen ohne Post übersprungen.` : ""}`;
    });

  return (
    <main className="page">
      <h1 className="px-1 text-lg font-semibold">Zahlen</h1>
      {loadError && <ErrorBox>{loadError}</ErrorBox>}
      {data && <Segmented value={figure} onChange={(f) => (setFigure(f), setNote(null), setError(null))} options={data.figures.map((f) => ({ value: f.id, label: f.name.split(" ")[0] }))} />}

      {rows.length > 0 && (
        <>
          <dl className="card grid grid-cols-2 gap-4 p-4">
            {[
              ["Aufrufe", num(sum.views)],
              ["Reaktionen", num(sum.interactions)],
              ["Reaktionen pro Aufruf", percent(sum.rate)],
              ["Posts", num(sum.posts)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="text-xl font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <section className="card p-4">
            <h2 className="font-semibold">Meiste Aufrufe</h2>
            <ol className="mt-2 divide-y divide-line">
              {sum.top.map((r) => (
                <li key={r.key} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0">
                    {r.url ? (
                      <a href={r.url} target="_blank" rel="noreferrer" className="block truncate text-accent underline">
                        {r.title || r.url}
                      </a>
                    ) : (
                      <span className="block truncate">{r.title || r.day}</span>
                    )}
                    <span className="text-xs text-muted">
                      {r.day ? `${new Date(`${r.day}T12:00:00`).toLocaleDateString("de-DE")} · ` : ""}
                      {num(interactions(r))} Reaktionen
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">{num(r.views)}</span>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}

      {data && (
        <section className="card space-y-3 p-4">
          <h2 className="font-semibold">CSV von {name}</h2>
          <p className="text-sm text-muted">Exportiere die Statistik in der Meta Business Suite oder in TikTok Studio als CSV. Beim nächsten Import werden bekannte Posts aktualisiert.</p>
          <input
            ref={input}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain"
            className="hidden"
            aria-label="CSV-Datei"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) importFile(f);
            }}
          />
          {error && <ErrorBox focus>{error}</ErrorBox>}
          {note && (
            <p role="status" className="text-sm text-soft">
              {note}
            </p>
          )}
          <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? "Liest …" : "CSV importieren"}
          </button>
          {rows.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost w-full"
              disabled={busy}
              onClick={() =>
                window.confirm(`Alle importierten Zahlen von ${name} löschen?`) &&
                run(async () => {
                  const r = await studioPost<{ stats: StatRow[] }>({ action: "stats-clear", figureId: figure });
                  setData((d) => d && { ...d, stats: r.stats });
                  return "Zahlen gelöscht.";
                })
              }
            >
              Zahlen von {name} löschen
            </button>
          )}
        </section>
      )}
    </main>
  );
}
