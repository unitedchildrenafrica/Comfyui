"use client";

import { useEffect, useState } from "react";
import { ErrorBox } from "@/components/ui";
import { api } from "@/lib/client";
import { type Cut, cutSeconds, formatClock } from "@/lib/cut";

export interface CutPickItem {
  promptId: string;
  filename: string;
  subfolder: string;
  label: string;
}

/** Galerie → „Zum Schnitt“: gewählte Videos an einen vorhandenen oder neuen Schnitt hängen */
export function AddToCut({ items, onClose, onDone }: { items: CutPickItem[]; onClose: () => void; onDone: (cut: Cut, added: number) => void }) {
  const [cuts, setCuts] = useState<Cut[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ cuts: Cut[] }>("/api/cuts")
      .then((r) => {
        setCuts(r.cuts);
        setName(`Schnitt ${r.cuts.length + 1}`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  async function add(id: string | null) {
    setBusy(true);
    setError(null);
    try {
      const clips = items.map((it) => ({ promptId: it.promptId, filename: it.filename, subfolder: it.subfolder, label: it.label, start: 0, end: null }));
      const r = await api<{ cut: Cut; added: number }>("/api/cuts", { method: "POST", json: { append: true, ...(id ? { id } : { name }), clips } });
      onDone(r.cut, r.added);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center" role="dialog" aria-modal="true" aria-label="Zum Schnitt hinzufügen" onClick={onClose}>
      <div className="card max-h-[85vh] w-full max-w-md space-y-3 overflow-y-auto rounded-b-none p-4 md:rounded-b-2xl" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }} onClick={(e) => e.stopPropagation()}>
        <h2 className="font-semibold">
          {items.length} {items.length === 1 ? "Video" : "Videos"} zum Schnitt hinzufügen
        </h2>
        <p className="text-xs text-muted">Die Videos werden nach Clip-Nummer einsortiert: erst alle Clip 1, dann alle Clip 2 … – auch zwischen die Clips, die schon im Schnitt sind. Verschieben und Kürzen kannst du danach im Schnitt.</p>
        {error && <ErrorBox>{error}</ErrorBox>}
        {!cuts && !error && <p className="text-sm text-muted">Lade …</p>}
        {(cuts ?? []).map((c) => (
          <button key={c.id} type="button" className="btn btn-ghost w-full justify-between text-left" disabled={busy} onClick={() => add(c.id)}>
            <span className="min-w-0 truncate">{c.name}</span>
            <span className="shrink-0 text-xs text-muted">
              {c.clips.length} Clips · {formatClock(cutSeconds(c.clips).seconds)}
            </span>
          </button>
        ))}
        {cuts && (
          <div className="flex gap-2">
            <input className="input flex-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name des neuen Schnitts" />
            <button type="button" className="btn btn-primary shrink-0" disabled={busy || !name.trim()} onClick={() => add(null)}>
              Neuer Schnitt
            </button>
          </div>
        )}
        <button type="button" className="btn btn-ghost w-full" onClick={onClose} disabled={busy}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}
