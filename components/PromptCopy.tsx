"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import type { PromptExport } from "@/lib/promptExport";

type Result = PromptExport & { files: number };

/**
 * Text in die Zwischenablage, der erst noch geladen wird. Safari (iPhone) erlaubt das Kopieren nur
 * direkt im Tipp – deshalb bekommt die Zwischenablage ein Versprechen statt des fertigen Textes.
 */
async function copyLater(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      return true;
    }
  } catch {}
  try {
    await navigator.clipboard.writeText(await text);
    return true;
  } catch {
    return false;
  }
}

/** Alle Prompts der gerade gezeigten Bilder (Ordner/Tag) kopieren – z. B. um einem Chat den Stil eines Sets zu zeigen */
export function PromptCopy({ url, what }: { url: string; what: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(Result & { copied: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    const loading = api<Result>(url);
    const copied = copyLater(loading.then((r) => r.text));
    try {
      const r = await loading;
      setResult({ ...r, copied: r.count > 0 && (await copied) });
    } catch (err) {
      await copied;
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const notes = result ? [result.duplicates ? `${result.duplicates} doppelte ausgelassen` : "", result.missing ? `zu ${result.missing} ${result.missing === 1 ? "Job" : "Jobs"} ist kein Prompt gespeichert` : ""].filter(Boolean).join(" · ") : "";
  return (
    <div className="space-y-2">
      <button type="button" className="btn btn-ghost w-full" disabled={busy} onClick={run}>
        {busy ? "Sammle Prompts …" : `📋 Prompts kopieren (${what})`}
      </button>
      {error && <p className="px-1 text-sm text-red-300">{error}</p>}
      {result && (
        <div className="card space-y-2 p-3 text-sm" role="status">
          {result.count === 0 ? (
            <p className="text-muted">Zu diesen {result.files} Dateien sind keine Prompts gespeichert.</p>
          ) : (
            <>
              <p className={result.copied ? "text-emerald-300" : "text-amber-200"}>
                {result.copied ? "✓ " : ""}
                {result.count} {result.count === 1 ? "Prompt" : "Prompts"} {result.copied ? "kopiert" : "gefunden – das Kopieren hat der Browser nicht erlaubt. Unten markieren und kopieren, oder als Textdatei laden."}
                <span className="text-muted">
                  {" "}
                  (aus {result.files} {result.files === 1 ? "Datei" : "Dateien"}
                  {notes ? ` · ${notes}` : ""})
                </span>
              </p>
              {!result.copied && <textarea className="input h-40 font-mono text-xs" readOnly value={result.text} aria-label="Prompts" onFocus={(e) => e.currentTarget.select()} />}
              <a className="inline-flex min-h-9 items-center text-accent underline" href={`${url}&download=1`} download>
                ⬇ als Textdatei
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}
