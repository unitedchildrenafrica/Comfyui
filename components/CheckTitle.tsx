"use client";

import { useState } from "react";
import { ErrorBox } from "@/components/ui";
import { cleanFileTitle } from "@/lib/check";

/** „Benenne die Bilder:“ – Titel eingeben, danach heißen alle Dateien des Sets Titel 1, Titel 2 … */
export function CheckTitleDialog({ set, count, initial, busy, error, onSave, onClose }: { set: string; count: number; initial: string; busy: boolean; error: string | null; onSave: (title: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(initial);
  const title = cleanFileTitle(value);
  return (
    // oben statt unten: so verdeckt die Handy-Tastatur das Feld nicht
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/70 p-3 pt-[10dvh] md:items-center md:pt-3" role="dialog" aria-modal="true" aria-label="Bilder benennen" onClick={onClose}>
      <form
        className="card flex w-full max-w-md flex-col gap-3 p-4"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (title && !busy) onSave(title);
        }}
      >
        <div>
          <h2 className="font-semibold">🏷 Benenne die Bilder:</h2>
          <p className="truncate text-xs text-muted">
            Set „{set}“ · {count} {count === 1 ? "Datei" : "Dateien"}
          </p>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
        <input
          className="input"
          aria-label="Titel für die Bilder"
          placeholder="z. B. Rapunzel"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={80}
          autoFocus
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="done"
        />
        <p className="text-sm text-soft" aria-live="polite">
          {title ? (
            count > 1 ? (
              <>
                Die Bilder heißen dann der Reihe nach <b>{title} 1</b>, <b>{title} 2</b> … bis <b>{title} {count}</b>.
              </>
            ) : (
              <>
                Das Bild heißt dann <b>{title} 1</b>.
              </>
            )
          ) : (
            "Titel eintippen – alle Bilder werden danach durchnummeriert."
          )}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Nicht jetzt
          </button>
          <button type="submit" className="btn btn-primary" disabled={!title || busy}>
            {busy ? "Benenne …" : "Umbenennen"}
          </button>
        </div>
      </form>
    </div>
  );
}
