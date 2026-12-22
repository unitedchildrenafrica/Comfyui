"use client";

import type { CheckSet } from "@/lib/check";

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Gehören die zwei Sets wohl zusammen? („Set_1“ und „Set_1_bonus“, oder derselbe Kunde) */
export function relatedSets(a: CheckSet, b: CheckSet): boolean {
  const [x, y] = [plain(a.name), plain(b.name)];
  if (x && y && (x.startsWith(y) || y.startsWith(x))) return true;
  return !!a.customer && a.customer.trim().toLowerCase() === b.customer.trim().toLowerCase();
}

/** Ziel wählen, in das ein Set gelegt wird – naheliegende Sets stehen oben */
export function CheckMergeDialog({ from, sets, busy, thumb, onPick, onClose }: { from: CheckSet; sets: CheckSet[]; busy: boolean; thumb: (s: CheckSet) => string | null; onPick: (into: CheckSet) => void; onClose: () => void }) {
  const others = sets.filter((s) => s.name !== from.name);
  const targets = [...others.filter((s) => relatedSets(from, s)), ...others.filter((s) => !relatedSets(from, s))];
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 md:items-center" role="dialog" aria-modal="true" aria-label="In anderes Set verschieben" onClick={onClose}>
      <div className="card flex max-h-[90dvh] w-full max-w-md flex-col gap-3 rounded-b-none p-4 md:rounded-b-2xl" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }} onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 className="font-semibold">↪ „{from.name}“ in ein anderes Set legen</h2>
          <p className="text-xs text-muted">
            Alle {from.count} {from.count === 1 ? "Datei wandert" : "Dateien wandern"} in das Set, das du antippst – ✓ und Aussortiertes bleiben erhalten. „{from.name}“ gibt es danach nicht mehr.
          </p>
        </div>
        <ul className="-mx-1 flex-1 space-y-2 overflow-y-auto px-1">
          {targets.map((s) => {
            const src = thumb(s);
            return (
              <li key={s.name}>
                <button type="button" className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-line bg-bg p-2 text-left" disabled={busy} onClick={() => onPick(s)}>
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-card">
                    {src ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <span aria-hidden>📁</span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {s.customer ? `👤 ${s.customer} · ` : ""}
                      {s.count} {s.count === 1 ? "Datei" : "Dateien"}
                    </span>
                  </span>
                  {relatedSets(from, s) && <span className="shrink-0 rounded-full border border-accent px-2 py-0.5 text-xs text-accent">passt</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <button type="button" className="btn btn-ghost w-full" onClick={onClose}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}
