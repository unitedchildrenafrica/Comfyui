"use client";

import { useState } from "react";
import Link from "next/link";
import { toggleEmbedding, usedEmbeddings } from "@/lib/embeddings";

/**
 * Embeddings zum Antippen unter einem Prompt-Feld: trägt „embedding:name“ in den Text ein bzw. wieder aus.
 * `fallback` = Text, der gilt, solange das Feld leer ist (Standard-Negativ) – der bleibt beim ersten
 * Embedding erhalten, statt durch das Embedding allein ersetzt zu werden.
 */
export function EmbeddingPicker({ available, value, onChange, fallback = "" }: { available: string[]; value: string; onChange: (text: string) => void; fallback?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const active = usedEmbeddings(value, available);
  const shown = q.trim() ? available.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase())) : available;
  const toggle = (name: string) => onChange(toggleEmbedding(value.trim() ? value : fallback, name));

  return (
    <div className="space-y-2">
      <button type="button" className="min-h-9 text-sm text-accent" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? "▾" : "▸"} Embeddings{active.length ? ` (${active.length} aktiv)` : ""}
      </button>
      {open && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          {available.length === 0 ? (
            <p className="text-sm text-muted">
              Noch keine Embeddings auf dem Pod. Unter{" "}
              <Link href="/modelle" className="text-accent underline">
                Modelle laden
              </Link>{" "}
              einen Link einfügen (Typ „Embedding“), dann erscheinen sie hier.
            </p>
          ) : (
            <>
              {available.length > 12 && <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Embedding suchen …" aria-label="Embedding suchen" />}
              <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto">
                {shown.map((n) => {
                  const on = active.includes(n);
                  return (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={on}
                      title={n}
                      className={`min-h-10 max-w-full truncate rounded-full border px-3 text-sm ${on ? "border-accent bg-accent/20 text-accent" : "border-line text-soft"}`}
                      onClick={() => toggle(n)}
                    >
                      {on ? "✓ " : "+ "}
                      {n.split("/").pop()}
                    </button>
                  );
                })}
                {!shown.length && <p className="text-sm text-muted">Nichts gefunden.</p>}
              </div>
              <p className="text-xs text-muted">Antippen trägt es in den Prompt ein, nochmal antippen nimmt es wieder heraus. Das Embedding muss zum Grundmodell passen (SD1 nur mit SD1, SDXL nur mit SDXL).</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
