"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { DEFAULT_WATERMARK, WM_ANCHORS, type WatermarkSettings } from "@/lib/watermark";

const SIZES: { value: WatermarkSettings["size"]; label: string }[] = [
  { value: "proportional", label: "Proportional" },
  { value: "fit", label: "Anpassen" },
  { value: "stretch", label: "Strecken" },
  { value: "tile", label: "Gekachelt" },
];
const RELATIVE: { value: WatermarkSettings["relativeTo"]; label: string }[] = [
  { value: "longest", label: "Längste Seite" },
  { value: "shortest", label: "Kürzeste Seite" },
  { value: "width", label: "Breite" },
  { value: "height", label: "Höhe" },
];

/** Einstellungen → Wasserzeichen (wird beim Herunterladen aus der Galerie aufs Bild gelegt) */
export function WatermarkSettingsCard() {
  const [s, setS] = useState<WatermarkSettings | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewOf, setPreviewOf] = useState<{ subfolder: string; filename: string } | null>(null);
  const [stamp, setStamp] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const apply = (r: { settings: WatermarkSettings; ready: boolean }) => {
    setS(r.settings);
    setReady(r.ready);
    setStamp(Date.now());
  };
  useEffect(() => {
    api<{ settings: WatermarkSettings; ready: boolean }>("/api/watermark").then(apply, (e: ApiError) => setError(e.message));
    // Vorschau mit dem neuesten Bild der Galerie
    api<{ items: { subfolder: string; filename: string }[] }>("/api/history?limit=1&kind=image").then(
      (r) => r.items[0] && setPreviewOf({ subfolder: r.items[0].subfolder, filename: r.items[0].filename }),
      () => {},
    );
  }, []);

  // Änderungen sofort anzeigen, kurz gesammelt speichern
  const latest = useRef<WatermarkSettings | null>(null);
  latest.current = s;
  const set = useCallback((patch: Partial<WatermarkSettings>) => {
    const next = latest.current ? { ...latest.current, ...patch } : null;
    if (!next) return;
    latest.current = next;
    setS(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api<{ settings: WatermarkSettings; ready: boolean }>("/api/watermark", { method: "PUT", json: latest.current }).then(
        (r) => {
          setReady(r.ready);
          setStamp(Date.now());
          setError(null);
        },
        (e: ApiError) => setError(e.message),
      );
    }, 400);
  }, []);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/watermark?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      apply(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  if (!s) return null;
  const numInput = (value: number, onChange: (v: number) => void, min: number, max: number, label: string) => (
    <input
      type="number"
      inputMode="numeric"
      className="input h-10 w-24 py-1"
      value={value}
      min={min}
      max={max}
      aria-label={label}
      onChange={(e) => e.target.value !== "" && onChange(Math.min(max, Math.max(min, Number(e.target.value))))}
    />
  );
  const previewUrl = `/api/watermark/preview?${new URLSearchParams({ ...(previewOf ?? {}), t: String(stamp) })}`;

  return (
    <section className="card space-y-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">💧 Wasserzeichen</h2>
        <label className="flex items-center gap-2 text-sm text-soft">
          <input type="checkbox" className="h-5 w-5" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Aktiviert
        </label>
      </div>
      <p className="text-xs text-muted">
        Wird beim Herunterladen aus der Galerie aufs Bild gelegt (Schalter „💧 mit Wasserzeichen“). Volle Auflösung, PNG bleibt PNG – verlustfrei. Die Originale bleiben unverändert.
      </p>
      {error && <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</p>}

      <div className="space-y-2">
        <p className="text-sm font-medium">Bilddatei</p>
        <div className="flex items-center gap-3">
          {s.file ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/watermark/file?t=${stamp}`} alt="Wasserzeichen" className="h-14 w-24 rounded-lg border border-line bg-[repeating-conic-gradient(#333_0_25%,#222_0_50%)] bg-[length:12px_12px] object-contain" />
          ) : (
            <span className="flex h-14 w-24 items-center justify-center rounded-lg border border-dashed border-line text-xs text-muted">keins</span>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{s.file ?? "Noch kein Wasserzeichen"}</p>
            <button type="button" className="btn btn-ghost mt-1 min-h-9 px-3 text-sm" disabled={busy} onClick={() => fileInput.current?.click()}>
              {busy ? "Lädt …" : s.file ? "Andere Datei …" : "Datei wählen …"}
            </button>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
          </div>
        </div>
      </div>

      <fieldset className="space-y-2 rounded-xl border border-line p-3">
        <legend className="px-1 text-sm font-medium">Größe</legend>
        {SIZES.map((o) => (
          <div key={o.value} className="space-y-2">
            <label className="flex min-h-10 items-center gap-3 text-sm">
              <input type="radio" name="wm-size" className="h-5 w-5" checked={s.size === o.value} onChange={() => set({ size: o.value })} />
              {o.label}
              {o.value === "proportional" && s.size === "proportional" && (
                <span className="ml-auto flex items-center gap-1">
                  {numInput(s.percent, (v) => set({ percent: v }), 1, 100, "Prozent")} %
                </span>
              )}
            </label>
            {o.value === "proportional" && (s.size === "proportional" || s.size === "tile") && (
              <label className="ml-8 flex items-center gap-2 text-sm text-soft">
                Relativ zu
                <select className="input h-10 flex-1 py-1" value={s.relativeTo} onChange={(e) => set({ relativeTo: e.target.value as WatermarkSettings["relativeTo"] })}>
                  {RELATIVE.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        ))}
        {s.size === "tile" && (
          <label className="ml-8 flex items-center gap-1 text-sm text-soft">
            Kachelgröße {numInput(s.percent, (v) => set({ percent: v }), 1, 100, "Prozent")} %
          </label>
        )}
      </fieldset>

      {s.size !== "stretch" && s.size !== "tile" && (
        <fieldset className="space-y-3 rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-medium">Position</legend>
          <label className="flex items-center gap-2 text-sm">
            Ankerpunkt
            <select className="input h-10 flex-1 py-1" value={s.anchor} onChange={(e) => set({ anchor: e.target.value as WatermarkSettings["anchor"] })}>
              {WM_ANCHORS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>Versatz</span>
            <label className="flex items-center gap-1">X {numInput(s.offsetX, (v) => set({ offsetX: v }), -5000, 5000, "Versatz X")}</label>
            <label className="flex items-center gap-1">Y {numInput(s.offsetY, (v) => set({ offsetY: v }), -5000, 5000, "Versatz Y")}</label>
            <span className="text-xs text-muted">px vom Rand</span>
          </div>
        </fieldset>
      )}

      <div className="space-y-2">
        <label className="flex items-center gap-3 text-sm">
          Deckkraft {numInput(s.opacity, (v) => set({ opacity: v }), 0, 100, "Deckkraft")}
          <input type="range" min={0} max={100} value={s.opacity} className="range flex-1" onChange={(e) => set({ opacity: Number(e.target.value) })} aria-label="Deckkraft Regler" />
        </label>
        <label className="flex min-h-10 items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5" checked={s.ignoreAlpha} onChange={(e) => set({ ignoreAlpha: e.target.checked })} />
          Alphakanal nicht benutzen
        </label>
        <button type="button" className="text-xs text-muted underline" onClick={() => set({ ...DEFAULT_WATERMARK, file: s.file, enabled: s.enabled })}>
          Standardwerte (13 %, Längste Seite, Oben-Links, 5/5, Deckkraft 75)
        </button>
      </div>

      {ready && (
        <div className="space-y-1">
          <p className="text-sm font-medium">Vorschau {previewOf ? "(neuestes Bild der Galerie)" : ""}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={previewUrl} alt="Vorschau mit Wasserzeichen" className="mx-auto max-h-[60vh] rounded-lg border border-line" />
        </div>
      )}
    </section>
  );
}
